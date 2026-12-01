'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const cds = require('@sap/cds');
const { executeJob, withIds } = require('../srv/lib/batch-job');
const { createSource } = require('../srv/lib/employee-time-source');
let server;
let base;
before(async () => {
  cds.env.variablePay.sourceMode = 'demo';
  cds.env.requires.db.credentials.url = ':memory:';
  server = await cds.server({ port: 0, in_memory: true, from: ['db/schema.cds', 'srv/eligibility-service.cds'] });
  if (!server.listening) await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/eligibility`;
});
after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  if (cds.db) await cds.db.disconnect();
});
async function request(path, method = 'GET', body) {
  const response = await fetch(`${base}${path}`, { method, signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: response.status === 204 ? null : await response.json() };
}
const params = { periodStart: '2026-01-01', periodEnd: '2026-12-31' };
async function completedJob(id) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const response = await request(`/CalculationJobs(${id})?$expand=results,employees,rules`);
    if (['COMPLETED', 'COMPLETED_WITH_ERRORS', 'FAILED'].includes(response.body.status)) return response.body;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Background job did not finish in five seconds.');
}
async function startJob() {
  const response = await request('/startCalculation', 'POST', params);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.status, 'QUEUED');
  return completedJob(response.body.ID);
}
test('OData metadata, settings and configuration are available without an employee selector', async () => {
  const metadata = await fetch(`${base}/$metadata`);
  assert.equal(metadata.status, 200);
  assert.match(await metadata.text(), /startCalculation/);
  const settings = await request('/Settings(1)');
  assert.equal(settings.status, 200); assert.equal(settings.body.sourceMode, 'demo');
  assert.equal(settings.body.defaultEmployeeId, undefined);
  assert.equal((await request('/TimeTypes')).body.value.length, 4);
});
test('one action replicates all relevant employees and calculates the entire population', async () => {
  const job = await startJob();
  assert.equal(job.status, 'COMPLETED');
  assert.equal(job.recordCount, 8); assert.equal(job.employeeCount, 5);
  assert.equal(job.processedEmployees, 5); assert.equal(job.successfulEmployees, 5); assert.equal(job.failedEmployees, 0);
  assert.equal(job.results.length, 5);
  assert.deepEqual(job.results.map(run => run.employeeId).sort(), ['12345678', '180', '181', 'cross-year', 'overlap']);
  const run = job.results.find(result => result.employeeId === '12345678');
  assert.equal(run.deductedDays, 47); assert.equal(run.country, 'SWE'); assert.equal(run.countrySource, 'POC_FALLBACK');
  const saved = await request(`/CalculationRuns(${run.ID})?$expand=inputs,slices,counters,rules`);
  assert.equal(saved.body.inputs.length, 3); assert.equal(saved.body.rules.length, 4);
  assert.equal(saved.body.counters[0].qualifyingDays, 199);
  assert.deepEqual(saved.body.slices.sort((a, b) => a.sequence - b.sequence).map(s => [s.startDate, s.endDate, s.eligible]), [
    ['2026-01-01', '2026-01-31', true], ['2026-02-01', '2026-02-28', false],
    ['2026-03-01', '2026-09-26', true], ['2026-09-27', '2026-10-15', false], ['2026-10-16', '2026-12-31', true]
  ]);
  const replication = await request(`/ReplicatedTimes?$filter=job_ID eq ${job.ID}`);
  assert.equal(replication.body.value.length, 8);
  assert.ok(replication.body.value.every(record => record.approvalStatus === 'APPROVED' && record.rule !== 'NONE'));
});
test('job evidence and employee results cannot be modified through OData', async () => {
  const job = await startJob();
  assert.equal((await request(`/CalculationJobs(${job.ID})`, 'PATCH', { status: 'COMPLETED' })).status, 405);
  assert.equal((await request(`/CalculationRuns(${job.results[0].ID})`, 'PATCH', { country: 'USA' })).status, 405);
  assert.equal((await request('/ReplicatedTimes', 'POST', { employeeId: 'spoof' })).status, 405);
});
test('configuration edits affect new jobs, not historical rule snapshots', async () => {
  const old = await startJob();
  assert.equal((await request("/TimeTypes('TT_MATERNITY')", 'PATCH', { thresholdDays: 200 })).status, 200);
  const next = await startJob();
  assert.equal(next.results.find(result => result.employeeId === '12345678').deductedDays, 28);
  assert.equal(old.rules.find(rule => rule.code === 'TT_MATERNITY').thresholdDays, 180);
  const saved = await request(`/CalculationRuns(${old.results[0].ID})?$expand=rules`);
  assert.equal(saved.body.rules.find(rule => rule.code === 'TT_MATERNITY').thresholdDays, 180);
  await request("/TimeTypes('TT_MATERNITY')", 'PATCH', { thresholdDays: 180 });
});
test('invalid dates and configuration are rejected before scheduling', async () => {
  assert.equal((await request('/startCalculation', 'POST', { periodStart: '2026-12-31', periodEnd: '2026-01-01' })).status, 400);
  assert.equal((await request("/TimeTypes('TT_MATERNITY')", 'PATCH', { thresholdDays: -1 })).status, 400);
  assert.equal((await request("/TimeTypes('TT_MATERNITY')", 'PATCH', { rule: 'INVALID' })).status, 400);
});
async function fixtureJob() {
  const rules = await cds.db.run(cds.ql.SELECT.from('variablepay.TimeTypes'));
  const job = { ID: cds.utils.uuid(), ...params, rules: withIds(rules), status: 'QUEUED', source: 'SYNTHETIC_DEMO', createdAt: new Date().toISOString() };
  await cds.db.run(cds.ql.INSERT.into('variablepay.CalculationJobs').entries(job));
  return job;
}
test('replication is committed before country lookup; an employee failure does not stop the others', async () => {
  const job = await fixtureJob();
  const source = createSource({ sourceMode: 'demo' });
  let observedSnapshot = false;
  const countryCalls = [];
  const country = source.country;
  source.country = async employeeId => {
    countryCalls.push(employeeId);
    const replicated = await cds.db.run(cds.ql.SELECT.from('variablepay.ReplicatedTimes').where({ job_ID: job.ID }));
    observedSnapshot = replicated.length === 8;
    if (employeeId === '180') throw new Error('Simulated remote failure');
    return country(employeeId);
  };
  await executeJob(job, source);
  assert.equal(observedSnapshot, true);
  assert.equal(countryCalls.length, 5); assert.equal(new Set(countryCalls).size, 5);
  const saved = await completedJob(job.ID);
  assert.equal(saved.status, 'COMPLETED_WITH_ERRORS'); assert.equal(saved.successfulEmployees, 4); assert.equal(saved.failedEmployees, 1);
  assert.equal(saved.results.length, 4); assert.equal(saved.employees.find(employee => employee.employeeId === '180').status, 'FAILED');
});
test('replication failure records a failed job without employee results', async () => {
  const job = await fixtureJob();
  await executeJob(job, { employeeTimes: async () => { throw new Error('Simulated page failure'); } });
  const saved = await completedJob(job.ID);
  assert.equal(saved.status, 'FAILED'); assert.equal(saved.results.length, 0); assert.equal(saved.employees.length, 0);
});
test('empty replication completes without inventing an employee population', async () => {
  const job = await fixtureJob();
  await executeJob(job, { employeeTimes: async () => [], country: async () => { throw new Error('Should not run'); } });
  const saved = await completedJob(job.ID);
  assert.equal(saved.status, 'COMPLETED'); assert.equal(saved.employeeCount, 0); assert.equal(saved.results.length, 0);
});
test('configuration edits during a job cannot change its replicated rules or calculations', async () => {
  const job = await fixtureJob();
  const source = createSource({ sourceMode: 'demo' });
  const country = source.country;
  source.country = async employeeId => {
    await cds.db.run(cds.ql.UPDATE('variablepay.TimeTypes').set({ thresholdDays: 200 }).where({ code: 'TT_MATERNITY' }));
    return country(employeeId);
  };
  try {
    await executeJob(job, source);
    const saved = await completedJob(job.ID);
    assert.equal(saved.results.find(result => result.employeeId === '12345678').deductedDays, 47);
    const replicated = await request(`/ReplicatedTimes?$filter=job_ID eq ${job.ID}`);
    assert.ok(replicated.body.value.filter(record => record.timeTypeCode === 'TT_MATERNITY').every(record => record.thresholdDays === 180));
  } finally {
    await cds.db.run(cds.ql.UPDATE('variablepay.TimeTypes').set({ thresholdDays: 180 }).where({ code: 'TT_MATERNITY' }));
  }
});
test('an active job prevents another trigger', async () => {
  const job = await fixtureJob();
  assert.equal((await request('/startCalculation', 'POST', params)).status, 409);
  await cds.db.run(cds.ql.UPDATE('variablepay.CalculationJobs').set({ status: 'FAILED' }).where({ ID: job.ID }));
});
