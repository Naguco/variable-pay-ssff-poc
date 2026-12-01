'use strict';

const DAY = 86400000;
const RULE_VERSION = 'calendar-annual-per-type-v1';

function toDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Dates must use YYYY-MM-DD.');
  const time = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) throw new Error(`Invalid date: ${value}`);
  return time / DAY;
}
const toDate = day => new Date(day * DAY).toISOString().slice(0, 10);

function validatePeriod(start, end) {
  const from = toDay(start);
  const to = toDay(end);
  if (from > to) throw new Error('Period start must be on or before period end.');
  if (to - from + 1 > 3660) throw new Error('The calculation period cannot exceed 3,660 days.');
  return { from, to, lookback: toDay(`${start.slice(0, 4)}-01-01`) };
}

/** Calendar-day PoC engine. A threshold counter is keyed by year + time-type.
 * Count overlapping records of the same type once; union all deductions.
 * Retain earlier threshold inputs to explain the annual allowance consumed.
 */
function calculateEligibility({ periodStart, periodEnd, records }) {
  const { from, to, lookback } = validatePeriod(periodStart, periodEnd);
  const inputs = [];
  const days = new Map();
  const seen = new Set();
  const thresholds = new Map();
  for (const record of records) {
    if (record.approvalStatus !== 'APPROVED' || record.rule === 'NONE') continue;
    if (!['FULL', 'THRESHOLD'].includes(record.rule)) throw new Error(`Unmapped time type: ${record.timeTypeCode}`);
    if (!record.sourceRecordId || seen.has(record.sourceRecordId)) {
      if (!record.sourceRecordId) throw new Error('A source record identifier is required.');
      continue;
    }
    seen.add(record.sourceRecordId);
    const start = toDay(record.startDate);
    const end = toDay(record.endDate);
    if (start > end) throw new Error(`Invalid LOA dates: ${record.sourceRecordId}`);
    const threshold = record.rule === 'THRESHOLD' ? record.thresholdDays : 0;
    if (!Number.isInteger(threshold) || threshold < 0 || threshold > 366) throw new Error('Invalid threshold configuration.');
    if (record.rule === 'THRESHOLD') {
      if (thresholds.has(record.timeTypeCode) && thresholds.get(record.timeTypeCode) !== threshold) throw new Error('Conflicting thresholds for the same time type.');
      thresholds.set(record.timeTypeCode, threshold);
    }
    const consideredStart = Math.max(start, record.rule === 'THRESHOLD' ? lookback : from);
    const consideredEnd = Math.min(end, to);
    if (consideredStart > consideredEnd) continue;
    const input = {
      sourceRecordId: record.sourceRecordId, timeTypeCode: record.timeTypeCode,
      timeTypeName: record.timeTypeName, approvalStatus: record.approvalStatus,
      rule: record.rule, thresholdDays: threshold,
      startDate: record.startDate, endDate: record.endDate, loaDays: end - start + 1,
      consideredStart: toDate(consideredStart), consideredEnd: toDate(consideredEnd),
      purpose: record.rule === 'THRESHOLD' ? 'Annual allowance and reporting-period impact' : 'Reporting-period impact',
      reportedQuantityDays: record.reportedQuantityDays ?? null, deductedDaysInPeriod: 0
    };
    inputs.push(input);
    for (let day = consideredStart; day <= consideredEnd; day++) {
      if (!days.has(day)) days.set(day, []);
      days.get(day).push(input);
    }
  }
  const annual = new Map();
  const slices = [];
  for (let day = lookback; day <= to; day++) {
    const date = toDate(day);
    const active = days.get(day) || [];
    const reasons = new Set();
    const byType = new Map();
    for (const input of active) {
      if (input.rule === 'FULL') {
        if (day >= from) {
          input.deductedDaysInPeriod++;
          reasons.add(`${input.timeTypeName}: full deduction`);
        }
      } else {
        if (!byType.has(input.timeTypeCode)) byType.set(input.timeTypeCode, []);
        byType.get(input.timeTypeCode).push(input);
      }
    }
    for (const [code, typeInputs] of byType) {
      const year = Number(date.slice(0, 4));
      const key = `${year}:${code}`;
      if (!annual.has(key)) annual.set(key, {
        year, timeTypeCode: code, thresholdDays: typeInputs[0].thresholdDays,
        qualifyingDays: 0, qualifyingDaysBeforePeriod: 0, deductedDaysInPeriod: 0, firstDeductedDate: null
      });
      const counter = annual.get(key);
      counter.qualifyingDays++;
      if (day < from) counter.qualifyingDaysBeforePeriod++;
      if (counter.qualifyingDays > counter.thresholdDays) {
        counter.firstDeductedDate ??= date;
        if (day >= from) {
          counter.deductedDaysInPeriod++;
          typeInputs.forEach(input => input.deductedDaysInPeriod++);
          reasons.add(`${typeInputs[0].timeTypeName}: above ${counter.thresholdDays}-day ${year} allowance`);
        }
      }
    }
    if (day < from) continue;
    const eligible = reasons.size === 0;
    const reason = eligible ? 'No deductible LOA on these dates' : [...reasons].sort().join('; ');
    const previous = slices.at(-1);
    if (previous && previous.eligible === eligible && previous.reason === reason) {
      previous.endDate = date;
      previous.days++;
    } else slices.push({ sequence: slices.length + 1, startDate: date, endDate: date, days: 1, eligible, reason });
  }
  const totalDays = to - from + 1;
  const deductedDays = slices.filter(slice => !slice.eligible).reduce((sum, slice) => sum + slice.days, 0);
  const eligibleDays = totalDays - deductedDays;
  inputs.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.sourceRecordId.localeCompare(b.sourceRecordId));
  const counters = [...annual.values()].sort((a, b) => a.year - b.year || a.timeTypeCode.localeCompare(b.timeTypeCode));
  return { ruleVersion: RULE_VERSION, totalDays, eligibleDays, deductedDays, eligiblePercent: Number((eligibleDays / totalDays * 100).toFixed(2)), inputs, counters, slices };
}

module.exports = { calculateEligibility, validatePeriod, toDay, toDate };
