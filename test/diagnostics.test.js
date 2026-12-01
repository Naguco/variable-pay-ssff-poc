'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { redactValue, sanitizeUrl, remoteErrorDetails } = require('../srv/lib/diagnostics');
const { SuccessFactorsClient } = require('../srv/lib/successfactors-client');

test('credentials and tokens are redacted recursively, including request URLs', () => {
  const output = redactValue({ password: 'password-value', nested: { client_secret: 'secret-value',
    message: 'Authorization: Bearer jwt-value; apiKey=key-value; password="password-value"' } });
  const serialized = JSON.stringify(output);
  for (const value of ['password-value', 'secret-value', 'jwt-value', 'key-value']) assert.ok(!serialized.includes(value));
  const url = sanitizeUrl('https://user:password-value@example.test/EmpJob?access_token=jwt-value&$filter=userId%20eq%20%27employee%27');
  assert.ok(!url.includes('password-value')); assert.ok(!url.includes('jwt-value'));
  assert.match(url, /example\.test\/EmpJob/);
});

function authenticationError() {
  return Object.assign(new Error('Request failed with status code 401'), { statusCode: 502, reason: {
    name: 'AxiosError', message: 'Remote rejected API-key-value',
    request: { url: 'https://example.test/odata/v2/EmpJob?api_key=API-key-value',
      headers: { Authorization: 'Basic encoded-credentials', APIKey: 'API-key-value', Accept: 'application/json' } },
    response: { status: 401, statusText: 'Unauthorized',
      headers: { 'www-authenticate': 'Basic realm="SuccessFactors"', 'x-request-id': 'request-123', 'set-cookie': 'private-cookie-value' },
      body: { error: { code: 'AUTH_ERROR', message: { value: 'API-key-value was rejected' }, access_token: 'private-token-value' } } }
  } });
}

test('CAP reason errors expose actual HTTP status, request and safe response diagnostics', () => {
  const details = remoteErrorDetails(authenticationError());
  assert.equal(details.capStatus, 502); assert.equal(details.remoteStatus, 401);
  assert.equal(details.authorizationScheme, 'Basic');
  assert.equal(details.responseHeaders['x-request-id'], 'request-123');
  assert.equal(details.responseHeaders['www-authenticate'], 'Basic realm="SuccessFactors"');
  assert.equal(details.responseHeaders['set-cookie'], undefined);
  assert.match(details.responseBody, /AUTH_ERROR/);
  const serialized = JSON.stringify(details);
  for (const secret of ['encoded-credentials', 'API-key-value', 'private-cookie-value', 'private-token-value']) assert.ok(!serialized.includes(secret), secret);
});

test('nested causes and circular errors are handled without dumping Error objects', () => {
  const inner = { message: 'Unauthorized', response: { status: 401, data: 'Bearer private-token' } };
  const outer = { message: 'Wrapped', cause: inner };
  inner.reason = outer;
  const details = remoteErrorDetails(outer);
  assert.equal(details.remoteStatus, 401); assert.equal(details.errorMessages.length, 2);
  assert.ok(!JSON.stringify(details).includes('private-token'));
  assert.ok(remoteErrorDetails(new Error('x'.repeat(5000))).errorMessages[0].length <= 2000);
});

test('remote failure logs correlate the job, employee, destination, request path and HTTP 401', async () => {
  const logs = [];
  const logger = { info: (event, data) => logs.push({ event, data }), warn: (event, data) => logs.push({ event, data }) };
  const error = authenticationError();
  const client = new SuccessFactorsClient(async () => ({ path: '/odata/v2', requestTimeout: 30000,
    send: async () => { throw error; } }), logger);
  await assert.rejects(() => client.country('employee', '2026-01-01', { jobId: 'job-123' }), error);
  const failed = logs.find(log => log.event === 'Remote request failed').data;
  assert.equal(failed.jobId, 'job-123'); assert.equal(failed.employeeId, 'employee');
  assert.equal(failed.service, 'SFEmpJob'); assert.equal(failed.destination, 'sf-sandbox');
  assert.equal(failed.remoteStatus, 401); assert.equal(failed.page, 1);
  assert.match(failed.requestPath, /^\/odata\/v2\/EmpJob\?/);
  assert.ok(!JSON.stringify(logs).includes('API-key-value'));
});
