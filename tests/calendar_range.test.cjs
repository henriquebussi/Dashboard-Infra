const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');

const source = fs.readFileSync('src/lib/calendarRange.ts', 'utf8');
const exportsForTest = {};
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText, { exports: exportsForTest });
const { calendarRange } = exportsForTest;

test('same-day selection covers the full local calendar day and caps today at now', () => {
  const now = new Date(2026, 11, 11, 10, 30);
  const previous = calendarRange('2026-12-10', '2026-12-10', now);
  assert.equal(previous.startTime, new Date(2026, 11, 10).toISOString());
  assert.equal(previous.endTime, new Date(2026, 11, 10, 23, 59, 59, 999).toISOString());
  const today = calendarRange('2026-12-10', '2026-12-11', now);
  assert.equal(today.endTime, now.toISOString());
});

test('missing, impossible, reversed and future dates cannot be applied', () => {
  const now = new Date(2026, 11, 11, 10, 30);
  for (const [from, to] of [
    ['', '2026-12-11'], ['2026-11-31', '2026-12-11'],
    ['2026-12-11', '2026-12-10'], ['2026-12-11', '2026-12-12'],
  ]) assert.equal(calendarRange(from, to, now), null);
});
