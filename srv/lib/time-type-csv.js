'use strict';

const { Rule } = require('./constants');
const COLUMNS = ['code', 'name', 'rule', 'thresholdDays'];
const MAX_CSV_BYTES = 1024 * 1024;
const MAX_RULES = 5000;

class CsvError extends Error {
  constructor(message, statusCode = 400) { super(message); this.statusCode = statusCode; }
}

/** Comma-separated UTF-8 CSV, including BOM, CRLF, quoted commas/newlines and escaped quotes. */
function parseTimeTypeCsv(csv) {
  if (typeof csv !== 'string' || !csv.trim()) throw new CsvError('Select a non-empty CSV file.');
  if (Buffer.byteLength(csv, 'utf8') > MAX_CSV_BYTES) throw new CsvError('CSV files must not exceed 1 MiB.', 413);
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(csv)) throw new CsvError('CSV contains unsupported control characters.');
  csv = csv.replace(/^\uFEFF/, '');
  const records = [];
  let fields = [], field = '', quoted = false, closedQuote = false, line = 1, rowLine = 1;
  const fail = message => { throw new CsvError(`CSV line ${line}: ${message}`); };
  const endField = () => { fields.push(field); field = ''; closedQuote = false; };
  const endRow = () => {
    if (fields.some(value => value.trim())) records.push({ values: fields, line: rowLine });
    if (records.length > MAX_RULES + 1) throw new CsvError(`CSV must contain at most ${MAX_RULES} rules.`);
    fields = [];
  };
  for (let i = 0; i < csv.length; i++) {
    const char = csv[i];
    if (quoted) {
      if (char === '"') {
        if (csv[i + 1] === '"') { field += '"'; i++; }
        else { quoted = false; closedQuote = true; }
      } else if (char === '\r' || char === '\n') {
        if (char === '\r' && csv[i + 1] === '\n') i++;
        field += '\n'; line++;
      } else field += char;
      continue;
    }
    if (char === ',') { endField(); continue; }
    if (char === '\r' || char === '\n') {
      endField(); endRow();
      if (char === '\r' && csv[i + 1] === '\n') i++;
      line++; rowLine = line;
      continue;
    }
    if (closedQuote) {
      if (char === ' ' || char === '\t') continue;
      fail('Unexpected text after a closing quote.');
    }
    if (char === '"') {
      if (field.trim()) fail('Unexpected quote in an unquoted field.');
      field = ''; quoted = true;
    } else field += char;
  }
  if (quoted) fail('Unclosed quoted field.');
  if (field || fields.length || closedQuote) { endField(); endRow(); }
  if (records.length < 2) throw new CsvError('CSV must include the header and at least one rule.');
  const header = records.shift().values.map(value => value.trim());
  if (header.length !== COLUMNS.length || new Set(header).size !== COLUMNS.length || COLUMNS.some(column => !header.includes(column))) {
    throw new CsvError(`CSV header must contain exactly: ${COLUMNS.join(',')}.`);
  }
  const codes = new Set();
  return records.map(record => {
    const error = message => { throw new CsvError(`CSV line ${record.line}: ${message}`); };
    if (record.values.length !== header.length) error('Expected four fields. Quote descriptions containing commas.');
    const row = Object.fromEntries(header.map((key, index) => [key, record.values[index].trim()]));
    if (!row.code || row.code.length > 40) error('Code is required and must not exceed 40 characters.');
    if (!row.name || row.name.length > 100) error('Description is required and must not exceed 100 characters.');
    if (!Object.values(Rule).includes(row.rule)) error('Rule must be FULL, THRESHOLD or NONE.');
    if (!/^\d+$/.test(row.thresholdDays) || Number(row.thresholdDays) > 366) error('Allowance must be an integer from 0 to 366.');
    if (codes.has(row.code)) error(`Duplicate time-type code: ${row.code}.`);
    codes.add(row.code);
    return { ...row, thresholdDays: Number(row.thresholdDays), line: record.line };
  });
}

module.exports = { parseTimeTypeCsv, MAX_CSV_BYTES, MAX_RULES };
