'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const cds = require('@sap/cds');
const { executeJob, withIds } = require('../srv/lib/batch-job');
const { createSource } = require('../srv/lib/employee-time-source');
const { buildUpsertPayload } = require('../srv/lib/mdf-publisher');
let server;
let base;
before(async () => {
  cds.env.variablePay.sourceMode = 'demo';
  cds.env.variablePay.mdf = { ...cds.env.variablePay.mdf, simulatedDelayMs: 0 };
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
  assert.equal(job.employeeScope, 'ALL'); assert.equal(job.selectedEmployees, null);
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
test('sending results records a simulated MDF transfer for every saved employee result', async () => {
  const job = await startJob();
  const slices = await request(`/EligibilitySlices?$filter=run/job_ID eq ${job.ID}&$count=true`);
  const response = await request('/sendResultsToSuccessFactors', 'POST', { jobId: job.ID });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.mode, 'SIMULATED');
  assert.equal(response.body.target, 'cust_VariablePayEligibility');
  assert.equal(response.body.employeeCount, 5);
  assert.equal(response.body.periodCount, slices.body['@odata.count']);
  const saved = await request(`/CalculationJobs(${job.ID})`);
  assert.ok(saved.body.sentAt); assert.equal(saved.body.sentEmployees, 5);
  assert.equal(saved.body.sentPeriods, response.body.periodCount);
  assert.match(saved.body.sendMessage, /Simulated/);
  const again = await request('/sendResultsToSuccessFactors', 'POST', { jobId: job.ID });
  assert.equal(again.status, 200);
  assert.ok(again.body.sentAt >= saved.body.sentAt);
});
test('sending is rejected for unknown, running and result-less executions', async () => {
  assert.equal((await request('/sendResultsToSuccessFactors', 'POST', { jobId: cds.utils.uuid() })).status, 404);
  const running = await fixtureJob();
  try {
    assert.equal((await request('/sendResultsToSuccessFactors', 'POST', { jobId: running.ID })).status, 409);
    await cds.db.run(cds.ql.UPDATE('variablepay.CalculationJobs').set({ status: 'FAILED' }).where({ ID: running.ID }));
    assert.equal((await request('/sendResultsToSuccessFactors', 'POST', { jobId: running.ID })).status, 400);
  } finally {
    await cds.db.run(cds.ql.UPDATE('variablepay.CalculationJobs').set({ status: 'FAILED' }).where({ ID: running.ID }));
  }
});
test('the MDF upsert payload uses a stable key per employee and period, with ordered eligibility periods', () => {
  const run = { ID: 'run-1', job_ID: 'job-1', employeeId: '12345678', periodStart: '2026-01-01', periodEnd: '2026-12-31', eligibleDays: 318,
    deductedDays: 47, totalDays: 365, eligiblePercent: '87.12', country: 'SWE', ruleVersion: 'v1' };
  const slices = [
    { run_ID: 'run-1', sequence: 2, startDate: '2026-02-01', endDate: '2026-12-31', days: 334, eligible: false, reason: 'x'.repeat(300) },
    { run_ID: 'run-1', sequence: 1, startDate: '2026-01-01', endDate: '2026-01-31', days: 31, eligible: true, reason: 'No deductible LOA' }
  ];
  const options = { entity: 'cust_VariablePayEligibility', periodsEntity: 'cust_VariablePayEligibilityPeriod', periodsNavigation: 'cust_periods' };
  const [record] = buildUpsertPayload([run], slices, options);
  assert.deepEqual(record.__metadata, { uri: "cust_VariablePayEligibility('12345678_2026-01-01_2026-12-31')", type: 'SFOData.cust_VariablePayEligibility' });
  assert.equal(record.externalCode, '12345678_2026-01-01_2026-12-31');
  assert.equal(record.cust_periods[0].__metadata.uri,
    "cust_VariablePayEligibilityPeriod(cust_VariablePayEligibility_externalCode='12345678_2026-01-01_2026-12-31',externalCode='1')");
  assert.equal(record.cust_periods[0].cust_VariablePayEligibility_externalCode, record.externalCode);
  const [quoted] = buildUpsertPayload([{ ...run, employeeId: "o'neil" }], [], options);
  assert.equal(quoted.__metadata.uri, "cust_VariablePayEligibility('o''neil_2026-01-01_2026-12-31')");
  assert.equal(record.cust_periodStart, `/Date(${Date.UTC(2026, 0, 1)})/`);
  assert.equal(record.cust_eligibleShare, '87.12');
  assert.deepEqual(record.cust_periods.map(period => [period.externalCode, period.cust_eligible]), [['1', true], ['2', false]]);
  assert.equal(record.cust_periods[1].cust_reason.length, 255);
});
test('a job for selected employees calculates only them, including an employee without relevant LOA', async () => {
  const response = await request('/startCalculation', 'POST', { ...params, employeeIds: [' 180 ', '12345678', 'no-leave', '180'] });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.employeeScope, 'SELECTED');
  assert.equal(response.body.selectedEmployees, '12345678, 180, no-leave');

  const job = await completedJob(response.body.ID);
  assert.equal(job.status, 'COMPLETED');
  assert.equal(job.employeeCount, 3);
  assert.equal(job.recordCount, 4);
  assert.deepEqual(job.results.map(run => run.employeeId).sort(), ['12345678', '180', 'no-leave']);
  assert.equal(job.results.find(run => run.employeeId === '12345678').deductedDays, 47);
  const noLeave = job.results.find(run => run.employeeId === 'no-leave');
  assert.equal(noLeave.eligibleDays, 365);
  assert.equal(noLeave.deductedDays, 0);
  assert.equal(job.employees.find(employee => employee.employeeId === 'no-leave').recordCount, 0);
  assert.equal(job.message, 'Processed 3 employees: 3 successful, 0 failed.');
});
test('a single selected employee gets a correctly worded summary', async () => {
  const response = await request('/startCalculation', 'POST', { ...params, employeeIds: ['181'] });
  const job = await completedJob(response.body.ID);
  assert.equal(job.message, 'Processed 1 employee: 1 successful, 0 failed.');
  assert.equal(job.results[0].deductedDays, 1);
});
test('invalid employee selections are rejected before scheduling', async () => {
  const start = employeeIds => request('/startCalculation', 'POST', { ...params, employeeIds });
  assert.equal((await start(['  '])).status, 400);
  assert.equal((await start(['a,b'])).status, 400);
  assert.equal((await start(['x'.repeat(101)])).status, 400);
  assert.equal((await start(Array.from({ length: 51 }, (_, index) => `user-${index}`))).status, 400);
});

test('CSV preview is read-only; import merges codes and preserves absent rules and historical evidence', async () => {
  const before = (await request('/TimeTypes')).body.value;
  const job = await startJob();
  const csv = 'code,name,rule,thresholdDays\nTT_MATERNITY,"Maternity, updated",THRESHOLD,200\nCSV_NEW,New leave,FULL,0\n';
  try {
    const preview = await request('/previewTimeTypeRules', 'POST', { csv });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.added, 1); assert.equal(preview.body.updated, 1);
    assert.deepEqual(preview.body.rows.map(row => row.operation), ['UPDATE', 'ADD']);
    assert.equal((await request("/TimeTypes('TT_MATERNITY')")).body.thresholdDays, 180);
    assert.equal((await request('/TimeTypes')).body.value.length, before.length);
    const imported = await request('/importTimeTypeRules', 'POST', { csv });
    assert.equal(imported.status, 200); assert.equal(imported.body.added, 1); assert.equal(imported.body.updated, 1);
    assert.equal((await request('/TimeTypes')).body.value.length, before.length + 1);
    assert.equal((await request("/TimeTypes('TT_MATERNITY')")).body.name, 'Maternity, updated');
    assert.equal((await request("/TimeTypes('STD')")).body.rule, 'NONE');
    const repeat = await request('/importTimeTypeRules', 'POST', { csv });
    assert.equal(repeat.body.added, 0); assert.equal(repeat.body.updated, 2);
    const saved = await request(`/CalculationJobs(${job.ID})?$expand=rules,results`);
    assert.equal(saved.body.rules.find(rule => rule.code === 'TT_MATERNITY').thresholdDays, 180);
    assert.equal(saved.body.results.find(run => run.employeeId === '12345678').deductedDays, 47);
  } finally {
    await cds.db.run(cds.ql.DELETE.from('variablepay.TimeTypes').where({ code: 'CSV_NEW' }));
    await cds.db.run(cds.ql.UPSERT.into('variablepay.TimeTypes').entries(before));
  }
});
test('invalid CSV rejects the entire import without partial changes', async () => {
  const before = (await request('/TimeTypes')).body.value;
  for (const csv of [
    'code,name,rule,thresholdDays\nCSV_NEW,Valid,FULL,0\nBAD,Invalid,THRESHOLD,-1',
    'code,name,rule,thresholdDays\nCSV_NEW,First,FULL,0\nCSV_NEW,Duplicate,FULL,0',
    'wrong,header\nA,B'
  ]) {
    const response = await request('/importTimeTypeRules', 'POST', { csv });
    assert.equal(response.status, 400, JSON.stringify(response.body));
  }
  assert.deepEqual((await request('/TimeTypes')).body.value, before);
  assert.equal((await request('/importTimeTypeRules', 'POST', { csv: 'x'.repeat(1024 * 1024 + 1) })).status, 413);
});
test('CSV requests larger than the default body-parser limit still validate correctly', async () => {
  const csv = 'code,name,rule,thresholdDays\n' + Array.from({ length: 1000 }, (_, i) => `CSV${i},${'n'.repeat(100)},FULL,0`).join('\n');
  assert.ok(Buffer.byteLength(csv) > 100 * 1024);
  const response = await request('/previewTimeTypeRules', 'POST', { csv });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.rows.length, 1000); assert.equal(response.body.added, 1000);
});
test('delete all removes only current rules, preserves historical snapshots, and blocks new jobs until import', async () => {
  const before = (await request('/TimeTypes')).body.value;
  const job = await startJob();
  try {
    const deleted = await request('/deleteAllTimeTypeRules', 'POST', {});
    assert.equal(deleted.status, 200); assert.equal(deleted.body.deleted, before.length);
    assert.equal((await request('/TimeTypes')).body.value.length, 0);
    assert.equal((await request('/startCalculation', 'POST', params)).status, 400);
    const saved = await request(`/CalculationJobs(${job.ID})?$expand=rules,results,replicatedTimes`);
    assert.equal(saved.body.rules.length, before.length); assert.equal(saved.body.results.length, 5);
    assert.equal(saved.body.replicatedTimes.length, 8);
    const inputs = await request(`/CalculationRuns(${job.results[0].ID})?$expand=inputs,rules,slices`);
    assert.ok(inputs.body.inputs.length); assert.ok(inputs.body.slices.length);
    assert.equal(inputs.body.rules.length, before.length);
    assert.equal((await request('/deleteAllTimeTypeRules', 'POST', {})).body.deleted, 0);
    const csv = 'code,name,rule,thresholdDays\n' + before.map(row => `${row.code},${row.name},${row.rule},${row.thresholdDays}`).join('\n');
    assert.equal((await request('/importTimeTypeRules', 'POST', { csv })).body.added, before.length);
    assert.equal((await startJob()).status, 'COMPLETED');
  } finally { await cds.db.run(cds.ql.UPSERT.into('variablepay.TimeTypes').entries(before)); }
});
