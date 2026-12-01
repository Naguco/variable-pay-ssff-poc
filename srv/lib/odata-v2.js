'use strict';

const { isIsoDate, toDay, timestampToDate, toTimestamp } = require('./dates');

/** SuccessFactors serializes Edm.DateTime as /Date(<ms>)/, optionally with an offset. */
const JSON_DATE = /^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/;

/** OData string literal for $filter values and key predicates. */
const literal = value => `'${String(value).replaceAll("'", "''")}'`;

/** OData V2 datetime literal (midnight) for an ISO date, for use in $filter. */
const dateTimeLiteral = isoDate => `datetime'${isoDate}T00:00:00'`;

/** Parses an Edm.DateTime JSON value, or an ISO date, into an ISO date. */
function parseDate(value) {
  if (isIsoDate(value)) {
    toDay(value);
    return value;
  }
  const match = typeof value === 'string' && JSON_DATE.exec(value);
  if (!match) throw new Error('SuccessFactors returned an invalid or missing date.');
  const ms = Number(match[1]);
  if (!Number.isFinite(new Date(ms).getTime())) throw new Error('SuccessFactors returned an invalid date.');
  return timestampToDate(ms);
}

/** Serializes an ISO date as an Edm.DateTime JSON value (UTC midnight). */
const formatDate = isoDate => `/Date(${toTimestamp(String(isoDate).slice(0, 10))})/`;

module.exports = { literal, dateTimeLiteral, parseDate, formatDate };
