'use strict';

/**
 * Calendar-date helpers. Dates are handled as ISO strings (YYYY-MM-DD) at the boundaries
 * and as UTC day numbers (days since 1970-01-01) for arithmetic, so time zones and
 * daylight-saving changes never shift a day.
 */

const DAY_MS = 86_400_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PERIOD_DAYS = 3660;

const isIsoDate = value => typeof value === 'string' && ISO_DATE.test(value);

/** Converts an ISO date to a UTC day number. Rejects malformed and non-existent dates. */
function toDay(value) {
  if (!isIsoDate(value)) throw new Error('Dates must use YYYY-MM-DD.');
  const time = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) {
    throw new Error(`Invalid date: ${value}`);
  }
  return time / DAY_MS;
}

/** Converts a UTC day number back to an ISO date. */
const toDate = day => new Date(day * DAY_MS).toISOString().slice(0, 10);

/** Converts a JavaScript timestamp (ms) to an ISO date. */
const timestampToDate = ms => new Date(ms).toISOString().slice(0, 10);

/** UTC midnight of an ISO date in milliseconds. */
const toTimestamp = value => toDay(value) * DAY_MS;

/**
 * Validates a reporting period and returns it as day numbers.
 * `allowanceStart` is January 1 of the first reporting year: annual allowances count leave from there.
 */
function parseReportingPeriod(start, end) {
  const from = toDay(start);
  const to = toDay(end);
  if (from > to) throw new Error('Period start must be on or before period end.');
  if (to - from + 1 > MAX_PERIOD_DAYS) throw new Error('The calculation period cannot exceed 3,660 days.');
  return { from, to, allowanceStart: toDay(`${start.slice(0, 4)}-01-01`) };
}

const nowIso = () => new Date().toISOString();

module.exports = { isIsoDate, toDay, toDate, timestampToDate, toTimestamp, parseReportingPeriod, nowIso };
