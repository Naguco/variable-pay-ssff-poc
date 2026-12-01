'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SuccessFactorsClient } = require('../srv/lib/successfactors-client');
const { parseDate: odataDate, literal } = require('../srv/lib/odata-v2');
const types = [{ code: 'FULL', name: 'Career', rule: 'FULL', thresholdDays: 0 }, { code: 'MAT', name: 'Maternity', rule: 'THRESHOLD', thresholdDays: 180 }, { code: 'SICK', rule: 'NONE', thresholdDays: 0 }];
const sfRecord = (id, userId = 'employee') => ({ externalCode: id, userId, timeType: 'MAT', approvalStatus: 'APPROVED', startDate: '/Date(1767225600000)/', endDate: '/Date(1782864000000)/', quantityInDays: '130' });
function setup(pages) {
  const requests = [];
  const services = [];
  const client = new SuccessFactorsClient(async name => {
    services.push(name);
    return { send: async request => {
      requests.push({ ...request, params: Object.fromEntries(new URL(request.path, 'https://example.test').searchParams) });
      const page = pages.shift();
      if (page instanceof Error) throw page;
      if (!Array.isArray(page?.results)) return page;
      const results = [...page.results];
      if (page.__next) Object.defineProperty(results, '$next', { value: page.__next });
      return results;
    } };
  });
  return { client, requests, services };
}
test('parses V2 dates and escapes user literals', () => {
  assert.equal(odataDate('/Date(1640995200000)/'), '2022-01-01');
  assert.equal(odataDate('/Date(1640995200000+0000)/'), '2022-01-01');
  assert.equal(literal("a'b"), "'a''b'");
  assert.throws(() => odataDate(null));
});
test('retrieval uses relevant rules, approved filter, annual lookback and all pages', async () => {
  const { client, requests, services } = setup([
    { results: [sfRecord('1')], __next: 'https://example.test/odata/v2/EmployeeTime?$skiptoken=next' },
    { results: [sfRecord('2'), sfRecord('3', 'other'), { ...sfRecord('4'), approvalStatus: 'CANCELLED' }] }
  ]);
  const records = await client.employeeTimes({ periodStart: '2026-09-01', periodEnd: '2026-12-31', timeTypes: types });
  assert.equal(records.length, 3); assert.deepEqual(services, ['SFEmployeeTime']);
  assert.equal(records[2].employeeId, 'other');
  assert.doesNotMatch(requests[0].params.$filter, /userId eq/);
  assert.match(requests[0].params.$filter, /approvalStatus eq 'APPROVED'/);
  assert.match(requests[0].params.$filter, /2026-01-01/); assert.match(requests[0].params.$filter, /2026-09-01/);
  assert.doesNotMatch(requests[0].params.$filter, /SICK/); assert.equal(requests[1].params.$skiptoken, 'next');
});
test('a selection restricts the filter and the returned records to those userIds', async () => {
  const { client, requests } = setup([{ results: [sfRecord('1', 'a'), sfRecord('2', 'b'), sfRecord('3', "o'neil")] }]);
  const records = await client.employeeTimes({
    periodStart: '2026-01-01', periodEnd: '2026-12-31', timeTypes: types, employeeIds: ['a', "o'neil"]
  });
  assert.deepEqual(records.map(record => record.employeeId), ['a', "o'neil"]);
  assert.match(requests[0].params.$filter, /\(userId eq 'a' or userId eq 'o''neil'\)/);
});
test('requests use a relative entity path and safely encode the OData filter', async () => {
  const { client, requests } = setup([{ results: [] }]);
  await client.employeeTimes({ periodStart: '2026-01-01', periodEnd: '2026-12-31', timeTypes: types });
  assert.ok(requests[0].path.startsWith('/EmployeeTime?'));
  assert.doesNotMatch(requests[0].path, /https?:| /);
});
test('unexpected or looping continuation resources fail instead of returning partial inputs', async () => {
  for (const next of ['https://example.test/odata/v2/EmployeeTime', 'https://example.test/odata/v2/EmpJob?$skiptoken=a']) {
    const { client } = setup([{ results: [], __next: next }]);
    await assert.rejects(() => client.employeeTimes({ periodStart: '2026-01-01', periodEnd: '2026-12-31', timeTypes: types }), /continuation/);
  }
  const { client } = setup([{ results: [], __next: '?$skiptoken=a' }, { results: [], __next: '?$skiptoken=a' }]);
  await assert.rejects(() => client.employeeTimes({ periodStart: '2026-01-01', periodEnd: '2026-12-31', timeTypes: types }), /repeated/);
});
test('absolute continuation hosts are never followed; the opaque query stays unchanged', async () => {
  const { client, requests, services } = setup([
    { results: [sfRecord('1')], __next: 'https://not-contacted.invalid/odata/v2/EmployeeTime?$skiptoken=opaque%2Btoken&paging=snapshot' },
    { results: [sfRecord('2')] }
  ]);
  assert.equal((await client.employeeTimes({ periodStart: '2026-01-01', periodEnd: '2026-12-31', timeTypes: types })).length, 2);
  assert.deepEqual(services, ['SFEmployeeTime']);
  assert.equal(requests[1].path, '/EmployeeTime?$skiptoken=opaque%2Btoken&paging=snapshot');
});
test('country uses reference date, latest sequence and company country', async () => {
  const job = { userId: 'employee', startDate: '2022-01-01', endDate: '9999-12-31', effectiveLatestChange: true, seqNumber: '1', countryOfCompany: 'USA' };
  const { client, requests, services } = setup([{ results: [job, { ...job, seqNumber: '2', countryOfCompany: 'SWE' }, { ...job, startDate: '2027-01-01', countryOfCompany: 'DEU' }] }]);
  const result = await client.country('employee', '2026-01-01');
  assert.equal(result.country, 'SWE'); assert.equal(result.countrySource, 'EMPJOB'); assert.equal(result.jobSeqNumber, '2');
  assert.equal(requests[0].params.asOfDate, '2026-01-01'); assert.deepEqual(services, ['SFEmpJob']);
});
test('missing country or applicable employee uses labelled Sweden fallback', async () => {
  for (const results of [[], [{ userId: 'employee', startDate: '2022-01-01', endDate: '9999-12-31', seqNumber: '1', countryOfCompany: null }]]) {
    const { client } = setup([{ results }]);
    const result = await client.country('employee', '2026-01-01');
    assert.equal(result.country, 'SWE'); assert.equal(result.countrySource, 'POC_FALLBACK');
  }
});
test('network errors do not masquerade as a missing employee', async () => {
  const { client } = setup([new Error('Unauthorized')]);
  await assert.rejects(() => client.country('employee', '2026-01-01'), /Unauthorized/);
});
test('malformed collections and open-ended LOA fail', async () => {
  await assert.rejects(() => setup([{}]).client.country('employee', '2026-01-01'), /unexpected/);
  await assert.rejects(() => setup([{ results: [{ ...sfRecord('1'), undeterminedEndDate: true }] }]).client.employeeTimes({ periodStart: '2026-01-01', periodEnd: '2026-12-31', timeTypes: types }), /Open-ended/);
});

test('CAP connects to declared named destinations and preserves V2 paging and query parameters', async () => {
  const http = require('node:http');
  const cds = require('@sap/cds');
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/successfactors/odata/v2/EmployeeTime') {
      const secondPage = url.searchParams.has('$skiptoken');
      res.end(JSON.stringify({ d: { results: [sfRecord(secondPage ? '2' : '1')],
        ...(secondPage ? {} : { __next: 'https://not-contacted.invalid/odata/v2/EmployeeTime?$skiptoken=opaque%2Btoken&paging=snapshot' }) } }));
    } else if (url.pathname === '/successfactorsfoundation/odata/v2/EmpJob') {
      res.end(JSON.stringify({ d: { results: [{ userId: 'employee', startDate: '/Date(1640995200000)/',
        endDate: '/Date(253402214400000)/', seqNumber: '1', effectiveLatestChange: true, countryOfCompany: 'USA' }] } }));
    } else {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: { message: 'Unexpected path' } }));
    }
  });
  server.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const previous = process.env.destinations;
  process.env.destinations = JSON.stringify([
    { name: 'sf-sandbox', url: `http://127.0.0.1:${server.address().port}`, authentication: 'NoAuthentication' }
  ]);
  try {
    const client = new SuccessFactorsClient();
    const times = await client.employeeTimes({ periodStart: '2026-01-01', periodEnd: '2026-12-31', timeTypes: types });
    assert.equal(times.length, 2);
    assert.deepEqual(times.map(record => record.sourceRecordId), ['1', '2']);
    const country = await client.country('employee', '2026-01-01');
    assert.equal(country.country, 'USA'); assert.equal(country.countrySource, 'EMPJOB');
    assert.equal(cds.services.SFEmployeeTime.kind, 'odata-v2');
    assert.equal(cds.services.SFEmployeeTime.destination, 'sf-sandbox');
    assert.equal(cds.services.SFEmpJob.destination, 'sf-sandbox');
    assert.equal(cds.services.SFEmployeeTime.requestTimeout, 30000);
    assert.equal(cds.services.SFEmployeeTime.path, '/successfactors/odata/v2');
    assert.equal(cds.services.SFEmpJob.path, '/successfactorsfoundation/odata/v2');
    assert.equal(requests.length, 3);
    const first = new URL(requests[0], 'http://localhost');
    assert.equal(first.pathname, '/successfactors/odata/v2/EmployeeTime');
    assert.doesNotMatch(first.searchParams.get('$filter'), /userId eq/);
    assert.match(first.searchParams.get('$filter'), /approvalStatus eq 'APPROVED'/);
    assert.equal(new URL(requests[1], 'http://localhost').searchParams.get('$skiptoken'), 'opaque+token');
    const jobRequest = new URL(requests[2], 'http://localhost');
    assert.equal(jobRequest.pathname, '/successfactorsfoundation/odata/v2/EmpJob');
    assert.equal(jobRequest.searchParams.get('asOfDate'), '2026-01-01');
    assert.equal(jobRequest.searchParams.get('$filter'), "userId eq 'employee'");
  } finally {
    if (previous === undefined) delete process.env.destinations; else process.env.destinations = previous;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
