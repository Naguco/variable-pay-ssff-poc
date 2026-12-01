'use strict';

const cds = require('@sap/cds');
const { SELECT, INSERT, UPDATE } = cds.ql;
const { validatePeriod } = require('./lib/calculator');
const { createSource, sourceConfig } = require('./lib/employee-time-source');
const { executeJob, withIds } = require('./lib/batch-job');

module.exports = class EligibilityService extends cds.ApplicationService {
  async init() {
    // This local, single-process PoC never silently resumes a crashed one-time job.
    const { CalculationJobs, TimeTypes } = cds.entities('variablepay');
    await cds.db.run(UPDATE(CalculationJobs).set({ status: 'FAILED', completedAt: new Date().toISOString(),
      message: 'Job interrupted by a server restart. Saved replication and completed results are retained; start a new job to rerun.' })
      .where({ status: { in: ['QUEUED', 'REPLICATING', 'CALCULATING'] } }));
    this.on('READ', 'Settings', req => {
      const demo = sourceConfig().sourceMode === 'demo';
      const settings = { ID: 1, sourceMode: demo ? 'demo' : 'live',
        sourceLabel: demo ? 'Synthetic demo fixtures — not live SuccessFactors' : 'Live SuccessFactors via destinations',
        defaultStart: demo ? '2026-01-01' : '2017-01-01', defaultEnd: demo ? '2026-12-31' : '2017-12-31' };
      return req.query.SELECT.one ? settings : [settings];
    });
    this.before(['CREATE', 'UPDATE'], 'TimeTypes', req => {
      if (req.data.code != null && !req.data.code.trim()) req.reject(400, 'Time-type code cannot be blank.');
      if (req.data.name != null && !req.data.name.trim()) req.reject(400, 'Time-type name cannot be blank.');
    });
    this.on('startCalculation', async req => {
      const { periodStart, periodEnd } = req.data;
      try { validatePeriod(periodStart, periodEnd); } catch (error) { return req.reject(400, error.message); }
      const tx = cds.tx(req);
      const running = await tx.run(SELECT.one.from(CalculationJobs).where({ status: { in: ['QUEUED', 'REPLICATING', 'CALCULATING'] } }));
      if (running) return req.reject(409, 'A calculation job is already running. Review its progress before starting another.');
      const rules = await tx.run(SELECT.from(TimeTypes).orderBy('code'));
      if (!rules.some(rule => ['FULL', 'THRESHOLD'].includes(rule.rule))) return req.reject(400, 'Configure at least one deductible time type before starting the job.');
      const source = createSource(sourceConfig());
      const job = {
        ID: cds.utils.uuid(), periodStart, periodEnd, source: source.source, status: 'QUEUED',
        createdAt: new Date().toISOString(), message: 'One-time job queued for all employees with relevant approved LOA.',
        recordCount: 0, employeeCount: 0, processedEmployees: 0, successfulEmployees: 0, failedEmployees: 0,
        rules: withIds(rules.map(({ code, name, rule, thresholdDays }) => ({ code, name, rule, thresholdDays })))
      };
      await tx.run(INSERT.into(CalculationJobs).entries(job));
      req.on('succeeded', () => {
        cds.spawn({ tenant: req.tenant, user: cds.User.privileged }, () =>
          executeJob(job, source, { tenant: req.tenant, user: cds.User.privileged }))
          .on('failed', () => cds.log('eligibility').error('Background worker failed; inspect saved job status.'));
      });
      return job;
    });
    return super.init();
  }
};
