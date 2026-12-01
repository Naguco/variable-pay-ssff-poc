'use strict';

const cds = require('@sap/cds');
const { SELECT, INSERT, UPDATE } = cds.ql;
const { calculateEligibility } = require('./calculator');
const { remoteErrorDetails } = require('./diagnostics');
const LOG = cds.log('eligibility');
const timestamp = () => new Date().toISOString();
const withIds = entries => entries.map(entry => ({ ID: cds.utils.uuid(), ...entry }));

/** One detached, one-time job. Remote I/O is outside short DB transactions.
 * Replicate the full selected population first. Calculate each employee from
 * that persisted snapshot; isolate employee failures and retain job progress.
 */
async function executeJob(job, source, context = {}) {
  const { CalculationJobs, ReplicatedTimes, JobEmployees, CalculationRuns } = cds.entities('variablepay');
  const transaction = fn => cds.db.tx({ tenant: context.tenant, user: context.user }, fn);
  const updateJob = values => transaction(tx => tx.run(UPDATE(CalculationJobs).set(values).where({ ID: job.ID })));
  const started = Date.now();
  let stage = 'REPLICATING';
  try {
    LOG.info('Batch replication started', { jobId: job.ID, source: source.source, periodStart: job.periodStart,
      periodEnd: job.periodEnd, timeTypes: job.rules.filter(rule => rule.rule !== 'NONE').map(rule => rule.code) });
    await updateJob({ status: 'REPLICATING', message: 'Fetching approved LOA for all employees and configured time types.' });
    const records = await source.employeeTimes(job.periodStart, job.periodEnd, job.rules, { jobId: job.ID });
    const unique = new Map();
    for (const record of records) {
      if (unique.has(record.sourceRecordId)) {
        if (JSON.stringify(unique.get(record.sourceRecordId)) !== JSON.stringify(record)) throw new Error('Conflicting duplicate source record.');
        continue;
      }
      unique.set(record.sourceRecordId, record);
    }
    const replicated = withIds([...unique.values()].map(record => ({ job_ID: job.ID, ...record })));
    const counts = new Map();
    for (const record of replicated) counts.set(record.employeeId, (counts.get(record.employeeId) || 0) + 1);
    const employees = withIds([...counts].sort(([a], [b]) => a.localeCompare(b)).map(([employeeId, recordCount]) => ({
      job_ID: job.ID, employeeId, recordCount, status: 'PENDING', message: null
    })));
    const fetchedAt = timestamp();
    // This transaction commits BEFORE the first country lookup/calculation.
    await transaction(async tx => {
      if (replicated.length) await tx.run(INSERT.into(ReplicatedTimes).entries(replicated));
      if (employees.length) await tx.run(INSERT.into(JobEmployees).entries(employees));
      await tx.run(UPDATE(CalculationJobs).set({ status: 'CALCULATING', fetchedAt, recordCount: replicated.length,
        employeeCount: employees.length, message: 'Replication saved. Calculating the discovered employee population.' }).where({ ID: job.ID }));
    });
    stage = 'CALCULATING';
    LOG.info('Batch replication saved', { jobId: job.ID, recordCount: replicated.length, employeeCount: employees.length,
      durationMs: Date.now() - started });
    let successful = 0;
    let failed = 0;
    for (const employee of employees) {
      let employeeStage = 'READING_SNAPSHOT';
      try {
        LOG.info('Employee processing started', { jobId: job.ID, employeeId: employee.employeeId, recordCount: employee.recordCount });
        const records = await transaction(tx => tx.run(SELECT.from(ReplicatedTimes).where({ job_ID: job.ID, employeeId: employee.employeeId })));
        employeeStage = 'COUNTRY_LOOKUP';
        const countryEvidence = await source.country(employee.employeeId, job.periodStart, { jobId: job.ID });
        employeeStage = 'CALCULATING';
        const result = calculateEligibility({ periodStart: job.periodStart, periodEnd: job.periodEnd, records });
        const run = {
          ID: cds.utils.uuid(), job_ID: job.ID, employeeId: employee.employeeId,
          periodStart: job.periodStart, periodEnd: job.periodEnd, source: source.source,
          fetchedAt, calculatedAt: timestamp(), ...countryEvidence, ...result,
          rules: withIds(job.rules.map(({ code, name, rule, thresholdDays }) => ({ code, name, rule, thresholdDays }))),
          inputs: withIds(result.inputs), counters: withIds(result.counters), slices: withIds(result.slices)
        };
        employeeStage = 'SAVING_RESULT';
        await transaction(async tx => {
          await tx.run(INSERT.into(CalculationRuns).entries(run));
          await tx.run(UPDATE(JobEmployees).set({ status: 'COMPLETED', result_ID: run.ID }).where({ ID: employee.ID }));
          await tx.run(UPDATE(CalculationJobs).set({ processedEmployees: successful + failed + 1, successfulEmployees: successful + 1,
            failedEmployees: failed }).where({ ID: job.ID }));
        });
        successful++;
        LOG.info('Employee result saved', { jobId: job.ID, employeeId: employee.employeeId, resultId: run.ID,
          country: run.country, countrySource: run.countrySource, eligibleDays: run.eligibleDays, deductedDays: run.deductedDays });
      } catch (error) {
        LOG.warn('Employee calculation failed', { jobId: job.ID, employeeId: employee.employeeId, stage: employeeStage, ...remoteErrorDetails(error) });
        failed++;
        await transaction(async tx => {
          await tx.run(UPDATE(JobEmployees).set({ status: 'FAILED', message: 'Country retrieval or calculation failed. Check destinations and input data.' }).where({ ID: employee.ID }));
          await tx.run(UPDATE(CalculationJobs).set({ processedEmployees: successful + failed, successfulEmployees: successful,
            failedEmployees: failed }).where({ ID: job.ID }));
        });
      }
    }
    await updateJob({ status: failed ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED', completedAt: timestamp(),
      message: employees.length ? `Processed ${employees.length} employees: ${successful} successful, ${failed} failed.` : 'No relevant approved LOA found. No employee calculations were required.' });
    LOG.info('Batch job completed', { jobId: job.ID, successfulEmployees: successful, failedEmployees: failed,
      status: failed ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED', durationMs: Date.now() - started });
  } catch (error) {
    LOG.warn('Batch job failed', { jobId: job.ID, stage, durationMs: Date.now() - started, ...remoteErrorDetails(error) });
    await updateJob({ status: 'FAILED', completedAt: timestamp(),
      message: 'Job could not finish. Check destination bindings and source data. Any saved replication and completed results remain available.' });
  }
}

module.exports = { executeJob, withIds };
