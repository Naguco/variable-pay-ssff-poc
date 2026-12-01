'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { calculateEligibility: calculate } = require('../srv/lib/calculator');
const { toDay, parseReportingPeriod } = require('../srv/lib/dates');
const record = (id, startDate, endDate, rule = 'THRESHOLD', type = 'MAT') => ({
  sourceRecordId: id, timeTypeCode: type, timeTypeName: type, startDate, endDate,
  rule, thresholdDays: 180, approvalStatus: 'APPROVED'
});
const year = records => calculate({ periodStart: '2026-01-01', periodEnd: '2026-12-31', records });

test('inclusive career-break deduction and gapless slices', () => {
  const result = year([record('1', '2026-02-01', '2026-02-28', 'FULL')]);
  assert.equal(result.totalDays, 365); assert.equal(result.deductedDays, 28);
  assert.deepEqual(result.slices.map(s => [s.startDate, s.endDate, s.eligible]), [
    ['2026-01-01', '2026-01-31', true], ['2026-02-01', '2026-02-28', false], ['2026-03-01', '2026-12-31', true]
  ]);
});
test('180 calendar days are exempt; day 181 is deducted', () => {
  assert.equal(year([record('1', '2026-01-01', '2026-06-29')]).deductedDays, 0);
  const result = year([record('1', '2026-01-01', '2026-06-30')]);
  assert.equal(result.deductedDays, 1); assert.equal(result.counters[0].firstDeductedDate, '2026-06-30');
});
test('short separate records accumulate, but gaps do not', () => {
  const result = year([record('1', '2026-03-01', '2026-05-31'), record('2', '2026-07-01', '2026-10-15')]);
  assert.equal(result.counters[0].qualifyingDays, 199);
  assert.equal(result.deductedDays, 19); assert.equal(result.counters[0].firstDeductedDate, '2026-09-27');
});
test('earlier threshold records remain in the snapshot for a later reporting period', () => {
  const result = calculate({ periodStart: '2026-09-01', periodEnd: '2026-10-15', records: [
    record('1', '2026-03-01', '2026-05-31'), record('2', '2026-07-01', '2026-10-15')
  ] });
  assert.equal(result.inputs.length, 2); assert.equal(result.inputs[0].deductedDaysInPeriod, 0);
  assert.equal(result.counters[0].qualifyingDaysBeforePeriod, 154); assert.equal(result.deductedDays, 19);
});
test('each time type has a separate annual allowance', () => {
  assert.equal(year([record('1', '2026-01-01', '2026-04-10', 'THRESHOLD', 'MAT'), record('2', '2026-05-01', '2026-08-08', 'THRESHOLD', 'FAMILY')]).deductedDays, 0);
});
test('allowances reset each calendar year for cross-year records', () => {
  const result = calculate({ periodStart: '2025-08-01', periodEnd: '2026-08-31', records: [record('1', '2025-08-01', '2026-08-31')] });
  assert.equal(result.counters[0].qualifyingDays, 153);
  assert.equal(result.counters[1].qualifyingDays, 243);
  assert.equal(result.deductedDays, 63); assert.equal(result.counters[1].firstDeductedDate, '2026-06-30');
});
test('overlapping records count once in counters and summary deductions', () => {
  const records = [record('1', '2026-01-01', '2026-09-30'), record('2', '2026-03-01', '2026-08-31'), record('3', '2026-07-15', '2026-08-15', 'FULL')];
  const result = year(records);
  assert.equal(result.counters[0].qualifyingDays, 273); assert.equal(result.deductedDays, 93);
  assert.equal(result.slices.reduce((a, s) => a + s.days, 0), 365);
  for (let i = 1; i < result.slices.length; i++) assert.equal(toDay(result.slices[i].startDate), toDay(result.slices[i - 1].endDate) + 1);
});
test('sickness, unapproved records, and duplicate IDs do not add deductions', () => {
  const full = record('1', '2026-02-01', '2026-02-28', 'FULL');
  const result = year([full, full, record('2', '2026-01-01', '2026-12-31', 'NONE'), { ...full, sourceRecordId: '3', approvalStatus: 'CANCELLED' }]);
  assert.equal(result.deductedDays, 28); assert.equal(result.inputs.length, 1);
});
test('empty inputs and leap years are fully eligible', () => {
  assert.equal(year([]).eligibleDays, 365);
  assert.equal(calculate({ periodStart: '2024-01-01', periodEnd: '2024-12-31', records: [] }).totalDays, 366);
});
test('invalid periods, source dates and configuration are rejected', () => {
  assert.throws(() => parseReportingPeriod('2026-02-30', '2026-12-31'), /Invalid date/);
  assert.throws(() => parseReportingPeriod('2026-12-31', '2026-01-01'), /start/);
  assert.throws(() => parseReportingPeriod('2020-01-01', '2040-01-01'), /3,660/);
  assert.throws(() => year([record('1', '2026-02-02', '2026-02-01')]), /Invalid LOA/);
  assert.throws(() => year([{ ...record('1', '2026-01-01', '2026-06-30'), thresholdDays: -1 }]), /threshold/);
});
