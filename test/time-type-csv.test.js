'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseTimeTypeCsv, MAX_CSV_BYTES, MAX_RULES } = require('../srv/lib/time-type-csv');
const header = 'code,name,rule,thresholdDays\n';

test('CSV parses rules, BOM, whitespace and reordered headers', () => {
  assert.deepEqual(parseTimeTypeCsv('\uFEFFname,code,thresholdDays,rule\r\n Leave , MAT ,180, THRESHOLD \r\n\r\n'), [
    { code: 'MAT', name: 'Leave', rule: 'THRESHOLD', thresholdDays: 180, line: 2 }
  ]);
  assert.equal(parseTimeTypeCsv(header + 'SICK,Sickness,NONE,0')[0].thresholdDays, 0);
});
test('CSV handles quoted commas, escaped quotes and multiline descriptions', () => {
  const rules = parseTimeTypeCsv(header + 'CAREER,"Career, unpaid ""break""",FULL,0\r\nMAT,"Family\r\nleave",THRESHOLD,180\r\n');
  assert.equal(rules[0].name, 'Career, unpaid "break"');
  assert.equal(rules[1].name, 'Family\nleave');
  assert.equal(rules[1].line, 3);
});
test('CSV rejects malformed structure and duplicate codes with line information', () => {
  assert.throws(() => parseTimeTypeCsv(header + 'A,Leave,FULL,0\n A ,Other,FULL,0'), /line 3: Duplicate/);
  assert.throws(() => parseTimeTypeCsv(header + 'A,Unquoted, comma,FULL,0'), /line 2: Expected four/);
  assert.throws(() => parseTimeTypeCsv(header + 'A,"Unclosed,FULL,0'), /Unclosed/);
  assert.throws(() => parseTimeTypeCsv(header + 'A,"Closed"junk,FULL,0'), /Unexpected text/);
  assert.throws(() => parseTimeTypeCsv('code,name,rule,rule\nA,Leave,FULL,0'), /header/);
  assert.throws(() => parseTimeTypeCsv('code;name;rule;thresholdDays\nA;Leave;FULL;0'), /header/);
});
test('CSV validates required fields, lengths, rule names and integer allowances', () => {
  for (const row of [',Leave,FULL,0', 'A,,FULL,0', 'A,Leave,INVALID,0', 'A,Leave,THRESHOLD,-1', 'A,Leave,THRESHOLD,1.5',
    'A,Leave,THRESHOLD,367', 'A,Leave,THRESHOLD,', `${'x'.repeat(41)},Leave,FULL,0`, `A,${'x'.repeat(101)},FULL,0`]) {
    assert.throws(() => parseTimeTypeCsv(header + row), /line 2/);
  }
  assert.equal(parseTimeTypeCsv(header + 'A,Leave,THRESHOLD,366')[0].thresholdDays, 366);
});
test('CSV rejects empty, oversized, excessive-row and control-character inputs', () => {
  assert.throws(() => parseTimeTypeCsv(''), /non-empty/);
  assert.throws(() => parseTimeTypeCsv(header), /at least one/);
  assert.throws(() => parseTimeTypeCsv('x'.repeat(MAX_CSV_BYTES + 1)), { statusCode: 413 });
  assert.throws(() => parseTimeTypeCsv(header + Array.from({ length: MAX_RULES + 1 }, (_, i) => `R${i},Leave,FULL,0`).join('\n')), /at most/);
  assert.throws(() => parseTimeTypeCsv(header + 'A,Leave\u0000,FULL,0'), /control characters/);
});
