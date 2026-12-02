'use strict';

const cds = require('@sap/cds');
const { SELECT, INSERT, UPDATE, UPSERT, DELETE } = cds.ql;
const { ACTIVE_JOB_STATUSES, isDeductible } = require('./lib/constants');
const { parseReportingPeriod, nowIso } = require('./lib/dates');
const { createSource, isDemoMode } = require('./lib/employee-time-source');
const { parseEmployeeSelection } = require('./lib/employee-selection');
const { newJob, scheduleJob, failInterruptedJobs } = require('./lib/batch-job');
const { buildUpsertPayload, sendToSuccessFactors } = require('./lib/mdf-publisher');
const { parseTimeTypeCsv } = require('./lib/time-type-csv');

const SETTINGS = Object.freeze({
  demo: {
    sourceMode: 'demo',
    sourceLabel: 'Synthetic demo fixtures — not live SuccessFactors',
    defaultStart: '2026-01-01',
    defaultEnd: '2026-12-31'
  },
  // The provided EmployeeTime sample contains relevant leave in 2017.
  live: {
    sourceMode: 'live',
    sourceLabel: 'Live SuccessFactors via destinations',
    defaultStart: '2017-01-01',
    defaultEnd: '2017-12-31'
  }
});

module.exports = class EligibilityService extends cds.ApplicationService {
  async init() {
    await failInterruptedJobs();
    this.on('READ', 'Settings', req => this.onReadSettings(req));
    this.before(['CREATE', 'UPDATE'], 'TimeTypes', req => this.checkTimeType(req));
    this.on('startCalculation', req => this.onStartCalculation(req));
    this.on('sendResultsToSuccessFactors', req => this.onSendResults(req));
    this.on('previewTimeTypeRules', req => this.onImportTimeTypes(req, false));
    this.on('importTimeTypeRules', req => this.onImportTimeTypes(req, true));
    this.on('deleteAllTimeTypeRules', async () => ({ deleted: await DELETE.from(cds.entities('variablepay').TimeTypes) }));
    return super.init();
  }

  /** Singleton describing the active input mode and the default reporting period. */
  onReadSettings(req) {
    const settings = { ID: 1, ...(isDemoMode() ? SETTINGS.demo : SETTINGS.live) };
    return req.query.SELECT.one ? settings : [settings];
  }

  checkTimeType(req) {
    const { code, name } = req.data;
    if (code != null && !code.trim()) req.reject(400, 'Time-type code cannot be blank.');
    if (name != null && !name.trim()) req.reject(400, 'Time-type name cannot be blank.');
  }

  /** Validate everything first; the import merges by code in the request transaction. */
  async onImportTimeTypes(req, save) {
    let parsed;
    try { parsed = parseTimeTypeCsv(req.data.csv); }
    catch (error) { return req.reject(error.statusCode || 400, error.message); }
    const { TimeTypes } = cds.entities('variablepay');
    const existing = await SELECT.from(TimeTypes).columns('code').where({ code: { in: parsed.map(row => row.code) } });
    const codes = new Set(existing.map(row => row.code));
    const rows = parsed.map(row => ({ ...row, operation: codes.has(row.code) ? 'UPDATE' : 'ADD' }));
    const summary = { added: rows.filter(row => row.operation === 'ADD').length, updated: existing.length };
    if (!save) return { ...summary, rows };
    await UPSERT.into(TimeTypes).entries(rows.map(({ code, name, rule, thresholdDays }) => ({ code, name, rule, thresholdDays })));
    return summary;
  }

  /**
   * Queues a one-time job for the reporting period, for all employees or the selected ones,
   * and starts it after the request commits.
   */
  async onStartCalculation(req) {
    const { CalculationJobs, TimeTypes } = cds.entities('variablepay');
    const { periodStart, periodEnd } = req.data;
    let employeeIds;
    try {
      parseReportingPeriod(periodStart, periodEnd);
      employeeIds = parseEmployeeSelection(req.data.employeeIds);
    } catch (error) {
      return req.reject(400, error.message);
    }
    if (await SELECT.one.from(CalculationJobs).where({ status: { in: ACTIVE_JOB_STATUSES } })) {
      return req.reject(409, 'A calculation job is already running. Review its progress before starting another.');
    }
    const timeTypes = await SELECT.from(TimeTypes).orderBy('code');
    if (!timeTypes.some(type => isDeductible(type.rule))) {
      return req.reject(400, 'Configure at least one deductible time type before starting the job.');
    }

    const source = createSource();
    const job = newJob({ periodStart, periodEnd, source: source.source, timeTypes, employeeIds });
    await INSERT.into(CalculationJobs).entries(job);
    req.on('succeeded', () => scheduleJob(job, source, req.tenant));
    return job;
  }

  /** Sends the saved results of a finished job to SuccessFactors (simulated MDF upsert). */
  async onSendResults(req) {
    const { CalculationJobs, CalculationRuns, EligibilitySlices } = cds.entities('variablepay');
    const { jobId } = req.data;
    const job = await SELECT.one.from(CalculationJobs).columns('ID', 'status').where({ ID: jobId });
    if (!job) return req.reject(404, 'Execution not found.');
    if (ACTIVE_JOB_STATUSES.includes(job.status)) {
      return req.reject(409, 'Wait for the execution to finish before sending its results.');
    }
    const runs = await SELECT.from(CalculationRuns).where({ job_ID: jobId }).orderBy('employeeId');
    if (!runs.length) return req.reject(400, 'This execution has no employee results to send.');
    const slices = await SELECT.from(EligibilitySlices).where({ run_ID: { in: runs.map(run => run.ID) } });

    const transfer = await sendToSuccessFactors(buildUpsertPayload(runs, slices), { jobId });
    const sentAt = nowIso();
    await UPDATE(CalculationJobs).set({
      sentAt,
      sentEmployees: transfer.employeeCount,
      sentPeriods: transfer.periodCount,
      sendMessage: transfer.message
    }).where({ ID: jobId });
    return { jobId, ...transfer, sentAt };
  }
};
