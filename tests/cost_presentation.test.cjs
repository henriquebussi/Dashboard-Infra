// Billing provenance/rendering regression checks using actual mapping + virtual JSX.
// No browser or real billing connection is claimed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, dependencies = {}) {
  const exports = {};
  const jsx = (type, props, key) => ({ type, props: props || {}, key });
  const source = fs.readFileSync(file, 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  }}).outputText;
  vm.runInNewContext(code, { exports, require(name) {
    if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
    if (name in dependencies) return dependencies[name];
    throw Error('Unexpected dependency: ' + name);
  }});
  return exports;
}
const mock = load('src/features/dashboard/mock-data.ts');
const history = load('src/features/dashboard/metricHistory.ts', { './mock-data': mock });
const overview = load('src/lib/overview.ts', { '@/features/dashboard/metricHistory': history });
const names = ['ArrowDownRight', 'ArrowRight', 'ArrowUpRight', 'HelpCircle', 'Minus'];
const icons = Object.fromEntries(names.map(name => [name, name]));
const source = load('src/features/dashboard/SourceDot.tsx', {
  '@/components/ui/tooltip': { Tooltip: 'Tooltip', TooltipContent: 'TooltipContent', TooltipTrigger: 'TooltipTrigger' },
});
const chartCalls = [];
const ui = load('src/features/dashboard/MetricCard.tsx', {
  'lucide-react': icons,
  '@/components/ui/card': { Card: 'Card', CardContent: 'CardContent' },
  '@/components/ui/badge': { Badge: 'Badge' },
  '@/components/ui/tooltip': { Tooltip: 'Tooltip', TooltipContent: 'TooltipContent', TooltipTrigger: 'TooltipTrigger' },
  './ApexChart': { ApexChart: function ApexChart(props) { chartCalls.push(props); return { type: 'Chart', props }; } },
  './mock-data': mock,
  './metricHistory': history,
  './SourceDot': source,
  './metricPresentation': load('src/features/dashboard/metricPresentation.ts'),
});
function expand(tree) {
  if (Array.isArray(tree)) return tree.map(expand);
  if (!tree || typeof tree !== 'object') return tree;
  if (typeof tree.type === 'function') return expand(tree.type(tree.props));
  return { ...tree, props: { ...tree.props, children: expand(tree.props.children) } };
}
function text(tree) {
  if (Array.isArray(tree)) return tree.map(text).join(' ');
  if (!tree || typeof tree !== 'object') return tree == null || typeof tree === 'boolean' ? '' : String(tree);
  return text(tree.props.children);
}
function inputReading(patch = {}) {
  return { current_value: 0, unit: 'USD', status: 'HEALTHY', available: false, source: 'unavailable',
    reason: 'Billing source is not configured', resources: [], time_series: [], metadata: {}, ...patch };
}
function mapped(reading, sectionId = 'cloud', metricId = 'cost') {
  const payload = { active_alerts: [], [sectionId]: {
    [sectionId === 'cloud' ? 'estimated_cost_usd' : 'cost_per_model']: reading,
  }};
  return overview.applyOverviewToSections(mock.sections, payload)
    .find(section => section.id === sectionId).metrics.find(metric => metric.id === metricId);
}
function render(metric, multiplier = 1) {
  chartCalls.length = 0;
  return expand(ui.MetricCard({ metric, period: '24h', multiplier, onSelect() {} }));
}

for (const [section, metricId] of [['cloud', 'cost'], ['tokens', 'model-cost']]) {
  test(`${section} unavailable billing never becomes a zero cost/history`, () => {
    const metric = mapped(inputReading(), section, metricId);
    assert.equal(metric.value, 'Indisponível');
    assert.equal(metric.change, '—');
    assert.equal(metric.available, false);
    assert.doesNotMatch(metric.label, /estimado/);
    assert.equal(metric.series.length, 0);
    const rendered = text(render(metric));
    assert.match(rendered, /Indisponível/);
    assert.match(rendered, /Billing source is not configured/);
    assert.doesNotMatch(rendered, /\$0|GCP real|Estimado/);
    assert.equal(chartCalls.length, 0);
  });
}

test('available estimated scalar keeps provenance and rule without synthetic history', () => {
  const metric = mapped(inputReading({ current_value: 12, available: true, source: 'estimated',
    reason: 'Explicit estimate rule: 10 units × USD 1.20' }));
  assert.equal(metric.value, '$12');
  assert.equal(metric.series.length, 0);
  const rendered = text(render(metric));
  assert.match(rendered, /Estimado/);
  assert.match(rendered, /Explicit estimate rule/);
  assert.match(rendered, /Sem histórico disponível/);
  assert.doesNotMatch(rendered, /GCP real/);
  assert.equal(chartCalls.length, 0);
});

test('explicitly available zero remains a zero and retains supplied real history', () => {
  const metric = mapped(inputReading({ available: true, source: 'gcp', reason: null,
    time_series: [{ timestamp: '2026-11-18T12:00:00Z', value: 0 }] }));
  assert.equal(metric.value, '$0');
  render(metric);
  assert.equal(chartCalls.length, 1);
  assert.equal(chartCalls[0].series[0].values[0], 0);
});

test('demonstration costs retain their dataset and explicit simulation badge', () => {
  const metric = mock.sections.find(s => s.id === 'cloud').metrics.find(m => m.id === 'cost');
  const copy = JSON.stringify(metric);
  const rendered = text(render(metric));
  assert.match(rendered, /Simulado/);
  assert.match(rendered, /\$18\.426/);
  assert.equal(chartCalls.length, 1);
  assert.equal(JSON.stringify(metric), copy);
});


test('unavailable provenance overrides an omitted availability flag', () => {
  const reading = inputReading();
  delete reading.available;
  const metric = mapped(reading);
  assert.equal(metric.available, false);
  assert.equal(metric.value, 'Indisponível');
  assert.equal(metric.series.length, 0);
});

test('source supplied reading uses neutral cost label, not estimate claim', () => {
  const metric = mapped(inputReading({ available: true, source: 'gcp', current_value: 12 }));
  assert.equal(metric.label, 'Custo de infraestrutura');
  assert.equal(metric.value, '$12');
});


test('root demo provenance overrides default gcp readings and never enters Real costs', () => {
  const payload = { data_source: 'demo', active_alerts: [], cloud: {
    estimated_cost_usd: inputReading({ available: true, source: 'gcp', current_value: 18426 }),
  }};
  const section = mock.sections.find(s => s.id === 'cloud');
  const mappedSections = overview.applyOverviewToSections([section], payload);
  const metric = mappedSections[0].metrics.find(m => m.id === 'cost');
  assert.equal(metric.source, 'demo');
  assert.equal(metric.label, 'Custo estimado');
  const rendered = text(render(metric));
  assert.match(rendered, /Simulado/);
  assert.doesNotMatch(rendered, /GCP real/);

  const { sanitizeRealSections } = load('src/features/dashboard/dashboardScope.ts', { './mock-data': mock });
  const real = sanitizeRealSections(mappedSections)[0].metrics.find(m => m.id === 'cost');
  assert.equal(real.available, false);
  assert.equal(real.source, 'unavailable');
  assert.equal(real.value, 'Indisponível');
  assert.equal(real.resources.length, 0);
  const realRendered = text(render(real));
  assert.doesNotMatch(realRendered, /\$18|GCP real|Simulado/);
  assert.equal(chartCalls.length, 0);
});

test('demonstration sparkline applies the environment multiplier once', () => {
  const metric = { ...mock.sections[0].metrics[0], series: Array(24).fill(10) };
  render(metric, 0.5);
  assert.equal(chartCalls.length, 1);
  assert.ok(chartCalls[0].series[0].values.every(value => value === 5));
});

test('GCP availability distinguishes measured uptime from returned telemetry', () => {
  const point = { timestamp: '2026-12-03T23:00:00Z', value: 0 };
  const cpu = inputReading({ unit: '%', available: true, source: 'gcp', time_series: [point] });
  const payload = { data_source: 'gcp', cloud: { cpu_percent: cpu } };
  assert.equal(overview.getOverviewAvailability(payload), null);
  assert.equal(overview.getOverviewTelemetryStatus(payload), 'gcp');
  assert.equal(overview.getOverviewTelemetryStatus({ ...payload, data_source: 'demo' }), null);
  assert.equal(overview.getOverviewTelemetryStatus({ ...payload, cloud: { cpu_percent: { ...cpu, source: 'cache' } } }), 'cache');
  assert.equal(overview.getOverviewTelemetryStatus({ ...payload, cloud: { cpu_percent: { ...cpu, source: 'estimated' } } }), null);
  assert.equal(overview.getOverviewTelemetryStatus({ data_source: 'gcp' }), null);
  const range = { startTime: '2026-12-03T00:00:00Z', endTime: '2026-12-03T23:59:59Z' };
  assert.equal(overview.getOverviewTelemetryStatus(payload, range), 'gcp');
  assert.equal(overview.getOverviewTelemetryStatus(payload, { ...range, endTime: range.startTime }), null);
  assert.equal(overview.getOverviewTelemetryStatus({ ...payload, data_source: 'demo' }, range), null);
  const measured = { ...payload, sla: { availability_percent: { ...cpu, current_value: 0 } } };
  assert.equal(overview.getOverviewAvailability(measured), '0%');
});

test('API success accepts measured zero and cached percentages, but rejects demo and unavailable values', () => {
  const rate = inputReading({ unit: '%', available: true, source: 'gcp' });
  const payload = reading => ({ data_source: 'gcp', sla: { api_success_percent: reading } });
  assert.equal(overview.getOverviewApiSuccess(payload(rate))?.current_value, 0);
  const cached = inputReading({ ...rate, current_value: 60.06, source: 'cache' });
  assert.equal(overview.getOverviewApiSuccess(payload(cached))?.source, 'cache');
  assert.equal(overview.getOverviewApiSuccess(payload({ ...rate, available: false })), null);
  assert.equal(overview.getOverviewApiSuccess({ ...payload(rate), data_source: 'demo' }), null);
});

test('collection status distinguishes retained readings, missing data and successful refresh', () => {
  const status = load('src/features/dashboard/CollectionStatus.tsx',
    { './metricPresentation': { formatSampleTime: () => '03/12/2026, 16:07:50' } });
  const props = { loading: false, stale: true, error: new Error('network'),
    hasData: true, observedAt: '2026-12-03T16:07:50Z', refetch() {} };
  assert.match(text(status.CollectionStatus(props)), /Dados desatualizados/);
  assert.match(text(status.CollectionStatus(props)), /Falha na atualização/);
  assert.match(text(status.CollectionStatus(props)), /03\/12\/2026/);
  assert.match(text(status.CollectionStatus(props)), /Tentar novamente/);
  assert.match(text(status.CollectionStatus({ ...props, hasData: false, observedAt: undefined })), /Dados indisponíveis/);
  assert.match(text(status.CollectionStatus({ ...props, stale: false, error: null })), /Coleta concluída/);
});

test('overview identifies provider collection failures separately from empty or unconfigured metrics', () => {
  const reading = inputReading({ metadata: { collection_failed: true } });
  const payload = { data_source: 'gcp', cloud: { cpu_percent: reading, memory_percent: inputReading() } };
  assert.equal(overview.countOverviewCollectionFailures(payload), 1);
  assert.equal(overview.countOverviewCollectionFailures({ ...payload, data_source: 'demo' }), 0);
});

test('slow-query readings identify Cloud Logging and keep the reference period visible', () => {
  const payload = { active_alerts: [], data_source: 'gcp', database: {
    slow_queries_count: inputReading({ unit: 'count', available: true, source: 'gcp',
      metadata: { provider: 'Cloud Logging' } }),
  } };
  const metric = overview.applyOverviewToSections(mock.sections, payload)
    .find(section => section.id === 'database').metrics.find(metric => metric.provider === 'Cloud Logging');
  const rendered = text(render(metric));
  assert.match(rendered, /Cloud Logging/);
  assert.match(rendered, /Período\s+24 horas/);
  assert.doesNotMatch(rendered, /Cloud Monitoring/);
});

test('database attention exposes the action attached to the backend alert ID', () => {
  const payload = { data_source: 'gcp', database: {
    cpu_io_percent: inputReading({ unit: '%', current_value: 91, available: true, source: 'gcp', status: 'CRITICAL' }),
  }, active_alerts: [{ metric_id: 'database.cpu-io', suggested_action: 'Analise as consultas com maior consumo de CPU.' }] };
  const metric = overview.applyOverviewToSections(mock.sections, payload)
    .find(section => section.id === 'database').metrics.find(metric => metric.id === 'cpu-io');
  assert.equal(metric.action, 'Analise as consultas com maior consumo de CPU.');
});

test('a healthy real reading does not inherit a demo action', () => {
  const payload = { data_source: 'gcp', active_alerts: [], database: {
    cpu_io_percent: cpuReading([30, 40, 45]),
  } };
  const sql = overview.applyOverviewToSections(mock.sections, payload).find(section => section.id === 'database');
  assert.equal(sql.metrics.find(metric => metric.id === 'cpu-io').action, undefined);
});

function assess(payload, realMode = true) {
  const { assessRecommendations } = load('src/features/dashboard/recommendations.ts', { '@/lib/overview': overview });
  return assessRecommendations(overview.applyOverviewToSections(mock.sections, payload), payload, realMode);
}

function cpuReading(values, patch = {}) {
  return inputReading({ available: true, source: 'gcp', current_value: values.at(-1) ?? 82, unit: '%',
    time_series: values.map((value, index) => ({ timestamp: `2026-11-18T1${index}:00:00Z`, value })), ...patch });
}

test('the default assessment tolerates isolated peaks and flags repeated pressure from partial data', () => {
  const payload = cpu => ({ data_source: 'gcp', active_alerts: [], cloud: { cpu_percent: cpu } });
  assert.equal(assess(payload(cpuReading([42, 43, 96]))).length, 0);
  assert.equal(assess(payload(cpuReading([82, 86]))).length, 0);
  const [recommendation] = assess(payload(cpuReading([86, 43, 82], { source: 'cache' })));
  assert.equal(recommendation.metric.id, 'cpu');
  assert.equal(recommendation.metric.value, '82%');
  assert.equal(recommendation.metric.source, 'cache');
  assert.equal(recommendation.kind, 'monitoring');
  assert.match(recommendation.evidence, /80%.*2 das 3/);
});

test('an existing alert wins over a capacity check for the same metric and needs no time series', () => {
  const payload = { data_source: 'gcp', active_alerts: [
    { metric_id: 'cloud.cpu', suggested_action: 'Confira a carga das VMs.' },
  ], cloud: { cpu_percent: cpuReading([85, 90, 92], { status: 'WARNING' }) },
  database: { active_connections: inputReading({ available: true, source: 'gcp', status: 'CRITICAL', current_value: 900 }) } };
  const recommendations = assess(payload);
  assert.equal(recommendations.length, 2);
  assert.equal(recommendations[0].metric.id, 'connections');
  assert.equal(recommendations[1].kind, 'warning');
  assert.equal(recommendations[1].action, 'Confira a carga das VMs.');
});

test('unavailable readings only yield advice when a collection failure is recorded', () => {
  const payload = { data_source: 'gcp', active_alerts: [], cloud: {
    cpu_percent: cpuReading([85, 90, 92], { available: false, source: 'unavailable', status: 'CRITICAL',
      metadata: { collection_failed: true } }),
    memory_percent: cpuReading([85, 90, 92], { source: 'estimated', status: 'CRITICAL' }),
    estimated_cost_usd: inputReading(),
  } };
  const recommendations = assess(payload);
  assert.equal(recommendations.length, 1);
  assert.equal(recommendations[0].metric.id, 'cpu');
  assert.equal(recommendations[0].kind, 'collection');
  assert.equal(recommendations[0].metric.value, 'Indisponível');
  assert.equal(assess({ ...payload, data_source: 'demo' }).length, 0);
  assert.equal(assess(null).length, 0);
  assert.ok(assess(null, false).some(item => item.metric.id === 'cpu-io'));
});

test('recurring event counts suggest investigation across SQL, jobs and Vertex AI', () => {
  for (const [category, field, id] of [
    ['database', 'slow_queries_count', 'slow-queries'],
    ['processing', 'failure_counts', 'failures'],
    ['tokens', 'rate_limit_breaches', 'rate-limits'],
  ]) {
    const payload = values => ({ data_source: 'gcp', active_alerts: [],
      [category]: { [field]: cpuReading(values, { unit: 'count' }) } });
    assert.equal(assess(payload([0, 0, 150])).length, 0);
    const [item] = assess(payload([150, 0, 2]));
    assert.equal(item.metric.id, id);
    assert.match(item.evidence, /2 das 3/);
  }
});

test('metric search accepts unaccented terms and matches discovered resources', () => {
  const scope = load('src/features/dashboard/dashboardScope.ts', { './mock-data': mock });
  const database = mock.sections.find(section => section.id === 'database');
  const byLabel = scope.getRealScopedSection(database, scope.ALL_SERVICES, 'utilizacao');
  assert.deepEqual(Array.from(byLabel.metrics, metric => metric.id), ['cpu-io']);

  const firstMetric = { ...database.metrics[0], resources: [{ name: 'instância ré́plica' }] };
  const byResource = scope.getRealScopedSection({ ...database, metrics: [firstMetric] }, scope.ALL_SERVICES, 'instancia replica');
  assert.equal(byResource.metrics[0].id, firstMetric.id);
});

test('activity chart uses the searched resource samples instead of the aggregate', () => {
  const scope = load('src/features/dashboard/dashboardScope.ts', { './mock-data': mock });
  const database = mock.sections.find(section => section.id === 'database');
  const points = [{ timestamp: '2026-11-18T10:00:00Z', value: 99 },
    { timestamp: '2026-11-18T11:00:00Z', value: 100 }];
  const payload = { data_source: 'gcp', active_alerts: [], database: {
    qps: inputReading({ available: true, source: 'gcp', time_series: points, resources: [
      { name: 'réplica A', value: 0, series: [0], timestamps: [points[1].timestamp] },
      { name: 'primário', value: 100, series: [100], timestamps: [points[0].timestamp] },
    ] }),
  } };
  const [live] = overview.applyOverviewToSections([database], payload);
  const filtered = scope.getRealScopedSection(live, scope.ALL_SERVICES, 'replica a');
  const chart = overview.buildOverviewChart(filtered, payload, { searching: true });
  assert.equal(chart.series.length, 1);
  assert.match(chart.series[0].name, /réplica A/);
  assert.deepEqual(Array.from(chart.series[0].values), [0]);
  const detail = history.getMetricHistory(filtered.metrics[0], '24h', 1);
  assert.deepEqual(Array.from(detail.labels), ['2026-11-18T11:00:00.000Z']);
  assert.equal(history.getMetricHistory(filtered.metrics[0], '24h', 1,
    { startTime: '2026-11-18T09:00:00Z', endTime: '2026-11-18T10:30:00Z' }), null);
});

test('demonstration grouping combines existing points without increasing resolution', () => {
  const metric = { ...mock.sections[0].metrics[0], series: Array.from({ length: 24 }, (_, i) => i) };
  const grouped = history.getMetricHistory(metric, '24h', 1, undefined, '6h');
  assert.deepEqual(Array.from(grouped.series[0].values), [2.5, 8.5, 14.5, 20.5]);
  assert.equal(history.getMetricHistory(metric, '24h', 1, undefined, '1m').series[0].values.length, 24);
});

test('real processing chart keeps queued and running jobs separate and preserves zero and gaps', () => {
  const section = mock.sections.find(item => item.id === 'processing');
  const payload = { data_source: 'gcp', active_alerts: [], processing: {
    queued_jobs: inputReading({ available: true, source: 'gcp', unit: 'count',
      time_series: [{ timestamp: '2026-11-18T10:00:00Z', value: 0 }] }),
    running_jobs: inputReading({ available: true, source: 'gcp', unit: 'count',
      time_series: [{ timestamp: '2026-11-18T11:00:00Z', value: 3 }] }),
  } };
  const [live] = overview.applyOverviewToSections([section], payload);
  const chart = overview.buildOverviewChart(live, payload);
  assert.deepEqual(Array.from(chart.series, line => [line.name, Array.from(line.values)]), [
    ['Tarefas na fila', [0, null]],
    ['Tarefas em execução', [null, 3]],
  ]);
});

test('availability precision preserves a drop below 100 and a measured zero', () => {
  assert.equal(overview.formatAvailabilityPercent(99.96), '99,96%');
  assert.equal(overview.formatAvailabilityPercent(99.99999), '<100%');
  assert.equal(overview.formatAvailabilityPercent(100), '100%');
  assert.equal(overview.formatAvailabilityPercent(0), '0%');
  assert.equal(overview.availabilityScope('cloudsql.googleapis.com/database/up'), 'Cloud SQL');
});

test('local costs preserve currency, fractions and cache provenance', () => {
  const reading = inputReading({ technical_source: 'internal-server', unit: 'BRL',
    current_value: 0.015, cost: { currency: 'BRL', amount: 0.015 }, available: true, source: 'cache', reason: null });
  const metric = mapped(reading);
  assert.equal(metric.technicalSource, 'internal-server');
  assert.equal(metric.monitoredService, undefined);
  assert.equal(metric.source, 'cache');
  assert.equal(metric.value, 'R$0,015');
  assert.equal(mapped({ ...reading, cost: { currency: 'BRL', amount: null } }).value, 'Indisponível');
  assert.equal(mapped({ ...reading, source: 'estimated' }).value, 'Indisponível');
  assert.equal(mapped({ ...reading, cost: { currency: 'USD', amount: 0.015 } }).value, 'Indisponível');
});

test('pt-BR dates, intervals and technical units preserve the measurement', () => {
  const presentation = load('src/features/dashboard/metricPresentation.ts');
  assert.equal(presentation.formatSampleTime('2026-12-15T23:30:00-03:00'), '16/12/2026, 02:30:00');
  assert.equal(presentation.periodNames['7d'], '7 dias');
  assert.equal(presentation.bucketNames['5m'], '5 min');
  assert.equal(presentation.unitLabel('queries/sec'), 'consultas/s');
  assert.equal(presentation.unitLabel('GiBy/s'), 'GiBy/s');
  assert.equal(overview.formatMetricValue(inputReading({available:true, source:'gcp', current_value:222, unit:'s'})), '3 min 42 s');
});

test('unfiltered demo cards match overview with localized numbers and durations', () => {
  const scope = load('src/features/dashboard/dashboardScope.ts', { './mock-data': mock });
  const resources = scope.getScopedResources('Produção', scope.ALL_SERVICES, '');
  for (const section of mock.sections) {
    const visible = scope.getScopedSection(section, scope.ALL_SERVICES, resources);
    for (const item of visible.metrics) assert.equal(item.value, section.metrics.find(m => m.id === item.id).value);
  }
  const items = mock.sections.flatMap(section => section.metrics);
  assert.equal(items.find(m => m.id === 'processing-time').value, '3 min 42 s');
  assert.equal(items.find(m => m.id === 'cpu').change, '+5,2%');
  assert.equal(items.find(m => m.id === 'availability').value, '99,96%');
});

test('sheet preview and chart samples share precision, units and UTC without parsing categories', () => {
  const { sampleLabel, formatSampleNumber, unitLabel } = load('src/features/dashboard/metricPresentation.ts');
  assert.equal(sampleLabel('2026-12-15T22:15:00-03:00'), '16/12/2026, 01:15:00 UTC');
  for (const label of ['01', '12:00', '2026-12-15', '2026-13-40T00:00:00Z']) assert.equal(sampleLabel(label), label);
  assert.equal(formatSampleNumber(99.9999), '99,9999');
  assert.equal(formatSampleNumber(0.00001), '0,00001');
  assert.equal(formatSampleNumber(0), '0');
  assert.equal(formatSampleNumber(2418.25), '2.418,25');
  assert.equal(unitLabel('jobs/h'), 'tarefas/h');
});
