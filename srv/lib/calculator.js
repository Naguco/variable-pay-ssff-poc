'use strict';

const { Rule } = require('./constants');
const { toDay, toDate, parseReportingPeriod } = require('./dates');

/**
 * Calendar-day eligibility engine (PoC rules).
 *
 * - FULL time types make every leave day in the reporting period non-eligible.
 * - THRESHOLD time types have a separate annual allowance per time type and calendar year.
 *   Leave days are counted from January 1, so earlier leave in the same year consumes the
 *   allowance; days above it are non-eligible.
 * - Overlapping records of the same time type count once. Deductions across all types are a
 *   union: no calendar day is deducted twice.
 */

const RULE_VERSION = 'calendar-annual-per-type-v1';
const ELIGIBLE_REASON = 'No deductible LOA on these dates';
const MAX_THRESHOLD_DAYS = 366;

/**
 * @param {{ periodStart: string, periodEnd: string, records: object[] }} input
 *   records: replicated LOA records with rule and thresholdDays of their time type
 * @returns saved result: totals, the LOA inputs used, annual counters and eligibility slices
 */
function calculateEligibility({ periodStart, periodEnd, records }) {
  const period = parseReportingPeriod(periodStart, periodEnd);
  const spans = collectInputs(records, period);
  const { slices, counters } = evaluateDays(spans, period);
  return summarize(period, spans.map(span => span.input), slices, counters);
}

/**
 * Validates the records and keeps those relevant for the period, each with the day range
 * that is evaluated (`start`..`end`). Threshold records are considered from January 1.
 */
function collectInputs(records, period) {
  const spans = [];
  const seenRecordIds = new Set();
  const thresholdByType = new Map();

  for (const record of records) {
    if (record.approvalStatus !== 'APPROVED' || record.rule === Rule.NONE) continue;
    if (record.rule !== Rule.FULL && record.rule !== Rule.THRESHOLD) {
      throw new Error(`Unmapped time type: ${record.timeTypeCode}`);
    }
    if (!record.sourceRecordId) throw new Error('A source record identifier is required.');
    if (seenRecordIds.has(record.sourceRecordId)) continue;
    seenRecordIds.add(record.sourceRecordId);

    const start = toDay(record.startDate);
    const end = toDay(record.endDate);
    if (start > end) throw new Error(`Invalid LOA dates: ${record.sourceRecordId}`);

    const isThreshold = record.rule === Rule.THRESHOLD;
    const thresholdDays = isThreshold ? record.thresholdDays : 0;
    assertThreshold(thresholdDays);
    if (isThreshold) assertConsistentThreshold(thresholdByType, record.timeTypeCode, thresholdDays);

    const evaluatedStart = Math.max(start, isThreshold ? period.allowanceStart : period.from);
    const evaluatedEnd = Math.min(end, period.to);
    if (evaluatedStart > evaluatedEnd) continue;

    spans.push({
      start: evaluatedStart,
      end: evaluatedEnd,
      input: {
        sourceRecordId: record.sourceRecordId,
        timeTypeCode: record.timeTypeCode,
        timeTypeName: record.timeTypeName,
        approvalStatus: record.approvalStatus,
        rule: record.rule,
        thresholdDays,
        startDate: record.startDate,
        endDate: record.endDate,
        loaDays: end - start + 1,
        consideredStart: toDate(evaluatedStart),
        consideredEnd: toDate(evaluatedEnd),
        purpose: isThreshold ? 'Annual allowance and reporting-period impact' : 'Reporting-period impact',
        reportedQuantityDays: record.reportedQuantityDays ?? null,
        deductedDaysInPeriod: 0
      }
    });
  }
  return spans;
}

function assertThreshold(days) {
  if (!Number.isInteger(days) || days < 0 || days > MAX_THRESHOLD_DAYS) {
    throw new Error('Invalid threshold configuration.');
  }
}

function assertConsistentThreshold(thresholdByType, timeTypeCode, days) {
  if (thresholdByType.has(timeTypeCode) && thresholdByType.get(timeTypeCode) !== days) {
    throw new Error('Conflicting thresholds for the same time type.');
  }
  thresholdByType.set(timeTypeCode, days);
}

/**
 * Walks every day from the allowance start to the period end. Days before the period only
 * consume allowances; days inside it produce eligibility slices.
 */
function evaluateDays(spans, period) {
  const inputsByDay = indexByDay(spans);
  const counters = new Map();
  const slices = [];

  for (let day = period.allowanceStart; day <= period.to; day++) {
    const date = toDate(day);
    const inPeriod = day >= period.from;
    const active = inputsByDay.get(day) ?? [];
    const reasons = new Set();

    for (const input of active) {
      if (input.rule === Rule.FULL && inPeriod) {
        input.deductedDaysInPeriod++;
        reasons.add(`${input.timeTypeName}: full deduction`);
      }
    }
    for (const typeInputs of groupThresholdInputsByType(active)) {
      applyAllowance(counters, typeInputs, date, inPeriod, reasons);
    }
    if (inPeriod) appendSlice(slices, date, reasons);
  }
  return { slices, counters: [...counters.values()] };
}

function indexByDay(spans) {
  const inputsByDay = new Map();
  for (const { start, end, input } of spans) {
    for (let day = start; day <= end; day++) {
      if (!inputsByDay.has(day)) inputsByDay.set(day, []);
      inputsByDay.get(day).push(input);
    }
  }
  return inputsByDay;
}

function groupThresholdInputsByType(inputs) {
  const byType = new Map();
  for (const input of inputs) {
    if (input.rule !== Rule.THRESHOLD) continue;
    if (!byType.has(input.timeTypeCode)) byType.set(input.timeTypeCode, []);
    byType.get(input.timeTypeCode).push(input);
  }
  return byType.values();
}

/** Counts one qualifying day for a time type; deducts it if the annual allowance is used up. */
function applyAllowance(counters, typeInputs, date, inPeriod, reasons) {
  const [first] = typeInputs;
  const year = Number(date.slice(0, 4));
  const key = `${year}:${first.timeTypeCode}`;
  if (!counters.has(key)) counters.set(key, newCounter(year, first));
  const counter = counters.get(key);

  counter.qualifyingDays++;
  if (!inPeriod) counter.qualifyingDaysBeforePeriod++;
  if (counter.qualifyingDays <= counter.thresholdDays) return;

  counter.firstDeductedDate ??= date;
  if (!inPeriod) return;
  counter.deductedDaysInPeriod++;
  for (const input of typeInputs) input.deductedDaysInPeriod++;
  reasons.add(`${first.timeTypeName}: above ${counter.thresholdDays}-day ${year} allowance`);
}

const newCounter = (year, input) => ({
  year,
  timeTypeCode: input.timeTypeCode,
  thresholdDays: input.thresholdDays,
  qualifyingDays: 0,
  qualifyingDaysBeforePeriod: 0,
  deductedDaysInPeriod: 0,
  firstDeductedDate: null
});

/** Extends the previous slice when eligibility and reason are unchanged; otherwise starts a new one. */
function appendSlice(slices, date, reasons) {
  const eligible = reasons.size === 0;
  const reason = eligible ? ELIGIBLE_REASON : [...reasons].sort().join('; ');
  const previous = slices.at(-1);
  if (previous && previous.eligible === eligible && previous.reason === reason) {
    previous.endDate = date;
    previous.days++;
    return;
  }
  slices.push({ sequence: slices.length + 1, startDate: date, endDate: date, days: 1, eligible, reason });
}

const byStartDate = (a, b) => a.startDate.localeCompare(b.startDate) || a.sourceRecordId.localeCompare(b.sourceRecordId);
const byYearAndType = (a, b) => a.year - b.year || a.timeTypeCode.localeCompare(b.timeTypeCode);

function summarize(period, inputs, slices, counters) {
  const totalDays = period.to - period.from + 1;
  const deductedDays = slices.filter(slice => !slice.eligible).reduce((sum, slice) => sum + slice.days, 0);
  const eligibleDays = totalDays - deductedDays;
  return {
    ruleVersion: RULE_VERSION,
    totalDays,
    eligibleDays,
    deductedDays,
    eligiblePercent: Number((eligibleDays / totalDays * 100).toFixed(2)),
    inputs: inputs.sort(byStartDate),
    counters: counters.sort(byYearAndType),
    slices
  };
}

module.exports = { calculateEligibility };
