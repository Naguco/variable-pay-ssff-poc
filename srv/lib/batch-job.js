'use strict';

const cds = require('@sap/cds');
const { SELECT, INSERT, UPDATE } = cds.ql;
const { JobStatus, ACTIVE_JOB_STATUSES, EmployeeStatus, Rule } = require('./constants');
const { nowIso } = require('./dates');
const { calculateEligibility } = require('./calculator');
const { remoteErrorDetails } = require('./diagnostics');
const { scopeOf, selectedEmployeeIds } = require('./employee-selection');

const LOG = cds.log('eligibility');

const Message = Object.freeze({
  QUEUED: 'One-time job queued for all employees with relevant approved LOA.',
  REPLICATING: 'Fetching approved LOA for all employees and configured time types.',
  CALCULATING: 'Replication saved. Calculating the discovered employee population.',
  NO_POPULATION: 'No relevant approved LOA found. No employee calculations were required.',
  EMPLOYEE_FAILED: 'Country retrieval or calculation failed. Check destinations and input data.',
  JOB_FAILED: 'Job could not finish. Check destination bindings and source data. '
    + 'Any saved replication and completed results remain available.',
  INTERRUPTED: 'Job interrupted by a server restart. Saved replication and completed results are retained; '
    + 'start a new job to rerun.',
  processed: (total, successful, failed) =>
    `Processed ${total} ${total === 1 ? 'employee' : 'employees'}: ${successful} successful, ${failed} failed.`
});

/** Adds a generated UUID key to each entry. */
const withIds = entries => entries.map(entry => ({ ID: cds.utils.uuid(), ...entry }));

/** Copies time-type configuration into a rule snapshot (JobRules, AppliedRules). */
const snapshotRules = timeTypes =>
  withIds(timeTypes.map(({ code, name, rule, thresholdDays }) => ({ code, name, rule, thresholdDays })));

/**
 * A queued job with a snapshot of the current time-type configuration.
 * `employeeIds` restricts the job to those employees; empty means the whole population.
 */
function newJob({ periodStart, periodEnd, source, timeTypes, employeeIds = [] }) {
  return {
    ID: cds.utils.uuid(),
    periodStart,
    periodEnd,
    ...scopeOf(employeeIds),
    source,
    status: JobStatus.QUEUED,
    createdAt: nowIso(),
    message: Message.QUEUED,
    recordCount: 0,
    employeeCount: 0,
    processedEmployees: 0,
    successfulEmployees: 0,
    failedEmployees: 0,
    rules: snapshotRules(timeTypes)
  };
}

/** Runs the job detached from the triggering request, as a privileged background task. */
function scheduleJob(job, source, tenant) {
  const context = { tenant, user: cds.User.privileged };
  cds.spawn(context, () => executeJob(job, source, context))
    .on('failed', () => LOG.error('Background worker failed; inspect saved job status.'));
}

/** Marks jobs left active by a previous process as failed. This single-process PoC never resumes jobs. */
async function failInterruptedJobs() {
  const { CalculationJobs } = cds.entities('variablepay');
  await cds.db.run(UPDATE(CalculationJobs)
    .set({ status: JobStatus.FAILED, completedAt: nowIso(), message: Message.INTERRUPTED })
    .where({ status: { in: ACTIVE_JOB_STATUSES } }));
}

/**
 * Executes a job once: replicates the full population first, then calculates each employee
 * from that persisted snapshot. Employee failures are isolated and progress is saved after
 * every employee. Remote calls run outside the short database transactions.
 */
async function executeJob(job, source, context = {}) {
  await new JobExecution(job, source, context).run();
}

class JobExecution {
  constructor(job, source, context) {
    this.job = job;
    this.source = source;
    this.context = context;
    this.entities = cds.entities('variablepay');
    this.successful = 0;
    this.failed = 0;
  }

  async run() {
    const started = Date.now();
    let stage = JobStatus.REPLICATING;
    try {
      const { employees, fetchedAt } = await this.replicate(started);
      stage = JobStatus.CALCULATING;
      for (const employee of employees) await this.calculateEmployee(employee, fetchedAt);
      await this.complete(employees.length, started);
    } catch (error) {
      LOG.warn('Batch job failed', {
        jobId: this.job.ID, stage, durationMs: Date.now() - started, ...remoteErrorDetails(error)
      });
      await this.updateJob({ status: JobStatus.FAILED, completedAt: nowIso(), message: Message.JOB_FAILED });
    }
  }

  /** Fetches the LOA records and commits them with the employee population before any calculation. */
  async replicate(started) {
    const { job, source } = this;
    const { CalculationJobs, ReplicatedTimes, JobEmployees } = this.entities;
    const employeeIds = selectedEmployeeIds(job);
    LOG.info('Batch replication started', {
      jobId: job.ID,
      source: source.source,
      periodStart: job.periodStart,
      periodEnd: job.periodEnd,
      employeeScope: job.employeeScope,
      selectedEmployees: employeeIds.length,
      timeTypes: job.rules.filter(rule => rule.rule !== Rule.NONE).map(rule => rule.code)
    });
    await this.updateJob({ status: JobStatus.REPLICATING, message: Message.REPLICATING });

    const query = { periodStart: job.periodStart, periodEnd: job.periodEnd, timeTypes: job.rules, employeeIds };
    const records = await source.employeeTimes(query, { jobId: job.ID });
    const replicated = withIds(uniqueBySourceRecord(records).map(record => ({ job_ID: job.ID, ...record })));
    const employees = withIds(employeePopulation(replicated, employeeIds).map(({ employeeId, recordCount }) => ({
      job_ID: job.ID, employeeId, recordCount, status: EmployeeStatus.PENDING, message: null
    })));
    const fetchedAt = nowIso();

    await this.transaction(async tx => {
      if (replicated.length) await tx.run(INSERT.into(ReplicatedTimes).entries(replicated));
      if (employees.length) await tx.run(INSERT.into(JobEmployees).entries(employees));
      await tx.run(UPDATE(CalculationJobs).set({
        status: JobStatus.CALCULATING,
        fetchedAt,
        recordCount: replicated.length,
        employeeCount: employees.length,
        message: Message.CALCULATING
      }).where({ ID: job.ID }));
    });
    LOG.info('Batch replication saved', {
      jobId: job.ID, recordCount: replicated.length, employeeCount: employees.length, durationMs: Date.now() - started
    });
    return { employees, fetchedAt };
  }

  async calculateEmployee(employee, fetchedAt) {
    const { job, source } = this;
    const { ReplicatedTimes } = this.entities;
    const logContext = { jobId: job.ID, employeeId: employee.employeeId };
    let stage = 'READING_SNAPSHOT';
    try {
      LOG.info('Employee processing started', { ...logContext, recordCount: employee.recordCount });
      const records = await this.transaction(tx =>
        tx.run(SELECT.from(ReplicatedTimes).where({ job_ID: job.ID, employeeId: employee.employeeId })));
      stage = 'COUNTRY_LOOKUP';
      const country = await source.country(employee.employeeId, job.periodStart, { jobId: job.ID });
      stage = 'CALCULATING';
      const result = calculateEligibility({ periodStart: job.periodStart, periodEnd: job.periodEnd, records });
      const run = this.newRun(employee, fetchedAt, country, result);
      stage = 'SAVING_RESULT';
      await this.saveResult(employee, run);
      this.successful++;
      LOG.info('Employee result saved', {
        ...logContext,
        resultId: run.ID,
        country: run.country,
        countrySource: run.countrySource,
        eligibleDays: run.eligibleDays,
        deductedDays: run.deductedDays
      });
    } catch (error) {
      LOG.warn('Employee calculation failed', { ...logContext, stage, ...remoteErrorDetails(error) });
      this.failed++;
      await this.saveFailure(employee);
    }
  }

  newRun(employee, fetchedAt, country, result) {
    const { job, source } = this;
    return {
      ID: cds.utils.uuid(),
      job_ID: job.ID,
      employeeId: employee.employeeId,
      periodStart: job.periodStart,
      periodEnd: job.periodEnd,
      source: source.source,
      fetchedAt,
      calculatedAt: nowIso(),
      ...country,
      ...result,
      rules: snapshotRules(job.rules),
      inputs: withIds(result.inputs),
      counters: withIds(result.counters),
      slices: withIds(result.slices)
    };
  }

  /** Saves the result, the employee outcome and the job progress atomically. */
  async saveResult(employee, run) {
    const { CalculationRuns, JobEmployees } = this.entities;
    await this.transaction(async tx => {
      await tx.run(INSERT.into(CalculationRuns).entries(run));
      await tx.run(UPDATE(JobEmployees)
        .set({ status: EmployeeStatus.COMPLETED, result_ID: run.ID })
        .where({ ID: employee.ID }));
      await tx.run(this.progressUpdate(this.successful + 1, this.failed));
    });
  }

  async saveFailure(employee) {
    const { JobEmployees } = this.entities;
    await this.transaction(async tx => {
      await tx.run(UPDATE(JobEmployees)
        .set({ status: EmployeeStatus.FAILED, message: Message.EMPLOYEE_FAILED })
        .where({ ID: employee.ID }));
      await tx.run(this.progressUpdate(this.successful, this.failed));
    });
  }

  progressUpdate(successful, failed) {
    return UPDATE(this.entities.CalculationJobs)
      .set({ processedEmployees: successful + failed, successfulEmployees: successful, failedEmployees: failed })
      .where({ ID: this.job.ID });
  }

  async complete(total, started) {
    const status = this.failed ? JobStatus.COMPLETED_WITH_ERRORS : JobStatus.COMPLETED;
    const message = total ? Message.processed(total, this.successful, this.failed) : Message.NO_POPULATION;
    await this.updateJob({ status, completedAt: nowIso(), message });
    LOG.info('Batch job completed', {
      jobId: this.job.ID,
      successfulEmployees: this.successful,
      failedEmployees: this.failed,
      status,
      durationMs: Date.now() - started
    });
  }

  transaction(fn) {
    return cds.db.tx({ tenant: this.context.tenant, user: this.context.user }, fn);
  }

  updateJob(values) {
    const { CalculationJobs } = this.entities;
    return this.transaction(tx => tx.run(UPDATE(CalculationJobs).set(values).where({ ID: this.job.ID })));
  }
}

/** Drops repeated records (e.g. across pages); the same key with different content is an error. */
function uniqueBySourceRecord(records) {
  const unique = new Map();
  for (const record of records) {
    const existing = unique.get(record.sourceRecordId);
    if (!existing) unique.set(record.sourceRecordId, record);
    else if (JSON.stringify(existing) !== JSON.stringify(record)) throw new Error('Conflicting duplicate source record.');
  }
  return [...unique.values()];
}

/**
 * Employees to calculate, with their replicated record counts, ordered by employee ID: the
 * selected employees (also those without relevant LOA), or everyone found in the replication.
 */
function employeePopulation(records, selectedIds) {
  const counts = new Map(selectedIds.map(id => [id, 0]));
  for (const { employeeId } of records) counts.set(employeeId, (counts.get(employeeId) ?? 0) + 1);
  return [...counts]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([employeeId, recordCount]) => ({ employeeId, recordCount }));
}

module.exports = { newJob, scheduleJob, executeJob, failInterruptedJobs, withIds };
