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

const urlExports = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/dashboardUrl.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: urlExports, require: () => exportsForTest });
const { readDashboardUrl, setDashboardPeriod } = urlExports;
const tabs = [{ id: 'overview' }, { id: 'qdrant' }];

test('shared dates retain the original exact window and preset changes clear the custom dates', () => {
  const params = new URLSearchParams('env=STAGING&aba=qdrant');
  const window = {
    from: '2026-12-10', to: '2026-12-10',
    startTime: '2026-12-10T03:00:00.000Z', endTime: '2026-12-11T02:59:59.999Z',
  };
  setDashboardPeriod(params, window);
  const read = readDashboardUrl(params, tabs, new Date('2026-12-14T00:00:00Z'));
  assert.equal(read.activeSection, 'qdrant');
  assert.equal(read.environment, 'Homologação');
  assert.deepEqual({ ...read.range }, window);
  setDashboardPeriod(params, '7d');
  assert.equal(params.toString(), 'env=STAGING&aba=qdrant&periodo=7d');
});

test('invalid URL values safely fall back without issuing an invalid custom window', () => {
  const params = new URLSearchParams('env=constructor&aba=unknown&periodo=custom&de=2026-11-31&ate=2026-12-01&inicio=x&fim=y');
  const read = readDashboardUrl(params, tabs);
  assert.equal(read.activeSection, 'overview');
  assert.equal(read.environment, 'Produção');
  assert.equal(read.period, '24h');
  assert.equal(read.range, undefined);
});
