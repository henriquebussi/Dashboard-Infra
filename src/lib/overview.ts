/**
 * Mapping helpers that project the backend `/metrics/overview` payload onto the
 * dashboard's view models. This keeps the UI fully functional with the REST API
 * even when live GCP Monitoring credentials are not configured.
 */

import type { Bucket, CalendarRange, MetricReadingDto, OverviewResponse } from '@/lib/api';
import type { Metric, SectionData } from '@/features/dashboard/mock-data';
import { getTimedMetricHistory } from '@/features/dashboard/metricHistory';

type MetricKeyMap = Record<string, string>;

/**
 * Frontend metric id → backend metric field name, per dashboard section.
 * Keep this in sync with schemas.py (DatabaseMetrics, CloudMetrics, …).
 */
export const METRIC_KEYS: Record<string, MetricKeyMap> = {
  database: {
    qps: 'qps',
    connections: 'active_connections',
    locks: 'locks',
    'slow-queries': 'slow_queries_count',
    'response-time': 'avg_response_time_ms',
    'cpu-io': 'cpu_io_percent',
    replication: 'replication_lag_seconds',
  },
  cloud: {
    cpu: 'cpu_percent',
    ram: 'memory_percent',
    disk: 'disk_percent',
    cost: 'estimated_cost_usd',
    uptime: 'uptime_percent',
  },
  storage: {
    usage: 'total_usage',
    buckets: 'bucket_volume_usage_percent',
    iops: 'iops',
    throughput: 'read_write_throughput_mb_s',
    latency: 'latency_ms',
  },
  processing: {
    queued: 'queued_jobs',
    running: 'running_jobs',
    'processing-time': 'avg_processing_time_seconds',
    failures: 'failure_counts',
  },
  tokens: {
    'tokens-day': 'daily_token_count',
    'model-cost': 'cost_per_model',
    'error-rate': 'error_rate_percent',
    'rate-limits': 'rate_limit_breaches',
  },
  sla: {
    availability: 'availability_percent',
    errors: 'error_counts_4xx_5xx',
    peak: 'peak_usage_percent',
    growth: 'growth_trend_percent',
  },
};

/** Backend metric fields used for the section-level trend chart. */
const SERIES_KEYS: Record<string, string[]> = {
  database: ['qps', 'avg_response_time_ms'],
  cloud: ['cpu_percent', 'uptime_percent', 'memory_percent'],
  storage: ['total_usage', 'bucket_volume_usage_percent', 'iops'],
  processing: ['queued_jobs', 'running_jobs', 'avg_processing_time_seconds', 'failure_counts'],
  tokens: ['daily_token_count'],
  sla: ['availability_percent', 'error_counts_4xx_5xx'],
};

const SERIES_METRIC_LABELS: Record<string, string> = {
  cpu_percent: 'Utilização de CPU',
  uptime_percent: 'Disponibilidade do serviço',
  memory_percent: 'Utilização de memória',
  disk_percent: 'Utilização de disco',
  qps: 'Consultas / s',
  avg_response_time_ms: 'Tempo médio de resposta (ms)',
  total_usage: 'Uso total',
  bucket_volume_usage_percent: 'Uso de buckets (%)',
  iops: 'IOPS',
  queued_jobs: 'Tarefas na fila',
  running_jobs: 'Tarefas em execução',
  daily_token_count: 'Tokens',
  availability_percent: 'Disponibilidade (%)',
  error_counts_4xx_5xx: 'Erros 4xx / 5xx',
};

const ptNumber = (value: number, digits = 0) =>
  value.toLocaleString('pt-BR', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });

const precisePercent = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 4 });

export function formatAvailabilityPercent(value: number): string {
  if (!Number.isFinite(value)) return 'Indisponível';
  const formatted = precisePercent.format(value);
  if (value < 100 && formatted === '100') return '<100%';
  if (value > 0 && formatted === '0') return '<0,0001%';
  return `${formatted}%`;
}

export function availabilityScope(metricType?: string): string {
  if (metricType?.startsWith('cloudsql.googleapis.com/')) return 'Cloud SQL';
  if (metricType?.startsWith('monitoring.googleapis.com/uptime_check/')) return 'Alvos dos testes de disponibilidade';
  return 'Escopo monitorado';
}

function compactNumber(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${ptNumber(value / 1_000_000, 2)}M`;
  if (abs >= 10_000) return `${ptNumber(value / 1_000, 1)}k`;
  if (abs >= 1_000) return ptNumber(value, 0);
  if (!Number.isInteger(value)) return ptNumber(value, 2);
  return ptNumber(value, 0);
}

function formatSeconds(value: number): string {
  if (Math.abs(value) >= 60) {
    const rounded = Math.round(Math.abs(value));
    const minutes = Math.floor(rounded / 60);
    const seconds = rounded % 60;
    return `${value < 0 ? '−' : ''}${minutes} min ${seconds} s`;
  }
  return `${ptNumber(value, 1)} s`;
}

/** Format a backend reading using its engineering/financial unit. */
export function formatMetricValue(reading: MetricReadingDto): string {
  if (reading.available === false) return 'Indisponível';
  const value = reading.current_value;
  switch (reading.unit) {
    case '%': {
      const digits = Number.isInteger(value) ? 0 : Math.abs(value) < 10 ? 2 : 1;
      return `${ptNumber(value, digits)}%`;
    }
    case 'USD':
    case 'BRL':
      return (reading.unit === 'BRL' ? 'R$' : '$') + value.toLocaleString('pt-BR', {
        maximumFractionDigits: 20, minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
      });
    case 'ms': {
      const digits = Number.isInteger(value) ? 0 : Math.abs(value) < 100 ? 1 : 0;
      return `${ptNumber(value, digits)} ms`;
    }
    case 's':
      return formatSeconds(value);
    case 'm':
      return `${ptNumber(value, 1)} min`;
    case 'TB':
      return `${ptNumber(value, 1)} TB`;
    case 'GB':
      return `${ptNumber(value, 1)} GB`;
    case 'MB':
      return `${ptNumber(value, 1)} MB`;
    case 'MB/s':
      return value >= 1000
        ? `${ptNumber(value / 1000, 1)} GB/s`
        : `${ptNumber(value, 1)} MB/s`;
    case 'GB/s':
      return `${ptNumber(value, 1)} GB/s`;
    case 'IOPS':
    case 'tokens':
    case 'requests':
    case 'count':
      return compactNumber(value);
    case 'queries/sec':
      return value.toLocaleString('pt-BR', { maximumSignificantDigits: 21 });
    default:
      return reading.unit
        ? `${compactNumber(value)} ${reading.unit}`
        : compactNumber(value);
  }
}

export function formatChange(reading: MetricReadingDto): string {
  if (reading.available === false) return '—';
  const change = reading.change_percentage;
  if (change === null || change === undefined || Number.isNaN(change)) return 'Sem base de comparação';
  const sign = change > 0 ? '+' : change < 0 ? '−' : '';
  const digits = Math.abs(change) < 1 ? 2 : 1;
  return `${sign}${ptNumber(Math.abs(change), digits)}%`;
}

function trendOf(reading: MetricReadingDto): Metric['trend'] {
  if (reading.trend === 'up' || reading.trend === 'down' || reading.trend === 'flat') {
    return reading.trend;
  }
  const change = reading.change_percentage ?? 0;
  if (change > 0) return 'up';
  if (change < 0) return 'down';
  return 'flat';
}

function severityOf(reading: MetricReadingDto): Metric['severity'] {
  if (reading.status === 'CRITICAL') return 'critical';
  if (reading.status === 'WARNING') return 'warning';
  return undefined;
}

function normalizeReading(raw: unknown): MetricReadingDto | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<MetricReadingDto> & Record<string, unknown>;
  if (typeof candidate.current_value !== 'number') return null;
  const technicalSource = candidate.technical_source ?? 'gcp';
  const source = candidate.source ?? (technicalSource === 'gcp' ? 'gcp' : 'unavailable');
  const cost = candidate.cost;
  const monetary = candidate.unit === 'USD' || candidate.unit === 'BRL';
  const missingRule = monetary && candidate.source === 'estimated' && !candidate.reason?.trim();
  const validCost = !cost || (cost.currency === candidate.unit && cost.amount === candidate.current_value);
  const available = candidate.available !== false && source !== 'unavailable' && validCost && !missingRule;

  const rawPoints = Array.isArray(candidate.time_series) && candidate.time_series.length > 0
    ? candidate.time_series
    : Array.isArray(candidate.time_series_points)
      ? (candidate.time_series_points as Array<{ timestamp: string; value: number }>)
      : [];

  const rawTimestamps = Array.isArray(candidate.timestamps) && candidate.timestamps.length > 0
    ? candidate.timestamps
    : rawPoints.map((p) => p.timestamp);

  return {
    technical_source: technicalSource,
    cost,
    current_value: candidate.current_value,
    unit: typeof candidate.unit === 'string' ? candidate.unit : '',
    status:
      candidate.status === 'CRITICAL'
        ? 'CRITICAL'
        : candidate.status === 'WARNING'
          ? 'WARNING'
          : 'HEALTHY',
    time_series: available ? rawPoints : [],
    change_percentage:
      typeof candidate.change_percentage === 'number' ? candidate.change_percentage : null,
    trend: candidate.trend ?? null,
    min_value: typeof candidate.min_value === 'number' ? candidate.min_value : null,
    max_value: typeof candidate.max_value === 'number' ? candidate.max_value : null,
    avg_value: typeof candidate.avg_value === 'number' ? candidate.avg_value : null,
    available,
    source,
    reason: missingRule ? 'Regra de estimativa ausente.' : candidate.reason ?? null,
    bucket_seconds: candidate.bucket_seconds ?? null,
    gcp_metric_types: Array.isArray(candidate.gcp_metric_types) ? candidate.gcp_metric_types : [],
    timestamps: available ? rawTimestamps : [],
    resources: available && Array.isArray(candidate.resources) ? candidate.resources : [],
    metadata:
      candidate.metadata && typeof candidate.metadata === 'object'
        ? (candidate.metadata as Record<string, unknown>)
        : {},
  };
}

/** Format an ISO UTC timestamp for chart axes (e.g. '14:30' or '08/11 14:30'). */
export function formatTimestampLabel(isoString: string): string {
  try {
    const dt = new Date(isoString);
    if (Number.isNaN(dt.getTime())) return isoString;
    const hours = String(dt.getUTCHours()).padStart(2, '0');
    const minutes = String(dt.getUTCMinutes()).padStart(2, '0');
    return `${dt.toLocaleDateString('pt-BR', { timeZone: 'UTC' })} ${hours}:${minutes} UTC`;
  } catch {
    return isoString;
  }
}

const ALIAS_MAP: Record<string, string[]> = {
  // Cloud
  cpu: ['cpu_percent', 'cpu_utilization'],
  cpu_percent: ['cpu', 'cpu_utilization'],
  memory: ['memory_percent', 'ram'],
  memory_percent: ['memory', 'ram'],
  disk: ['disk_percent'],
  disk_percent: ['disk'],
  cost: ['estimated_cost_usd'],
  estimated_cost_usd: ['cost'],
  uptime: ['uptime_percent'],
  uptime_percent: ['uptime'],

  // Database
  qps: ['queries_per_second', 'queries'],
  queries_per_second: ['qps', 'queries'],
  connections: ['active_connections'],
  active_connections: ['connections'],
  locks: ['lock_waits'],
  lock_waits: ['locks'],
  slow_queries: ['slow_queries_count'],
  slow_queries_count: ['slow_queries'],
  response_time: ['avg_response_time_ms'],
  avg_response_time_ms: ['response_time'],
  cpu_io: ['cpu_io_percent'],
  cpu_io_percent: ['cpu_io'],
  replication_lag: ['replication_lag_seconds'],
  replication_lag_seconds: ['replication_lag'],

  // Storage
  usage: ['total_usage', 'total_bytes'],
  total_usage: ['usage', 'total_bytes'],
  bucket_usage: ['bucket_volume_usage_percent', 'bucket_bytes'],
  bucket_volume_usage_percent: ['bucket_usage', 'bucket_bytes'],
  throughput: ['read_write_throughput_mb_s'],
  read_write_throughput_mb_s: ['throughput'],
  latency: ['latency_ms'],
  latency_ms: ['latency'],

  // Processing
  queued: ['queued_jobs'],
  queued_jobs: ['queued'],
  running: ['running_jobs'],
  running_jobs: ['running'],
  processing_time: ['avg_processing_time_seconds'],
  avg_processing_time_seconds: ['processing_time'],
  failures: ['failure_counts'],
  failure_counts: ['failures'],

  // Tokens
  tokens_day: ['daily_token_count'],
  daily_token_count: ['tokens_day'],
  tokens_week: ['weekly_token_count'],
  weekly_token_count: ['tokens_week'],
  model_cost: ['cost_per_model'],
  cost_per_model: ['model_cost'],
  error_rate: ['error_rate_percent'],
  error_rate_percent: ['error_rate'],
  rate_limits: ['rate_limit_breaches'],
  rate_limit_breaches: ['rate_limits'],

  // SLA
  availability: ['availability_percent'],
  availability_percent: ['availability'],
  errors: ['error_counts_4xx_5xx'],
  error_counts_4xx_5xx: ['errors'],
  peak: ['peak_usage_percent'],
  peak_usage_percent: ['peak'],
  growth: ['growth_trend_percent'],
  growth_trend_percent: ['growth'],
};

/** Read a metric field from the overview payload by section + backend field name. */
export function getCategoryReading(
  overview: OverviewResponse | null,
  sectionId: string,
  metricKey: string,
): MetricReadingDto | null {
  if (!overview) return null;
  const category = overview[sectionId as keyof OverviewResponse] as Record<string, unknown> | undefined;
  if (!category || typeof category !== 'object') return null;

  if (category[metricKey] !== undefined) {
    const reading = normalizeReading(category[metricKey]);
    if (reading) return reading;
  }

  const aliases = ALIAS_MAP[metricKey] ?? [];
  for (const alt of aliases) {
    if (category[alt] !== undefined) {
      const reading = normalizeReading(category[alt]);
      if (reading) return reading;
    }
  }

  return null;
}

export function getMetricReading(
  overview: OverviewResponse | null,
  sectionId: string,
  metricId: string,
): MetricReadingDto | null {
  const key = METRIC_KEYS[sectionId]?.[metricId];
  if (!key) return null;
  return getCategoryReading(overview, sectionId, key);
}

/**
 * Build the section-level chart series and exact timestamp labels from backend readings.
 */
export function buildOverviewChart(
  section: SectionData,
  overview: OverviewResponse | null,
  { searching = false, range, bucket }: { searching?: boolean; range?: CalendarRange; bucket?: Bucket } = {},
) {
  if (!overview) return null;
  const keys = SERIES_KEYS[section.id] ?? [];
  const series = section.metrics.flatMap(metric => {
    const key = METRIC_KEYS[section.id]?.[metric.id];
    if ((!searching && !keys.includes(key)) || (overview.data_source !== 'demo' && metric.source === 'demo')) return [];
    return getTimedMetricHistory(metric, range, bucket).map(({ name, points }) => ({
      name: metric.resourceHistoryOnly ? `${metric.label} · ${name}` : SERIES_METRIC_LABELS[key] ?? metric.label,
      source: metric.source ?? 'gcp',
      unit: metric.unit ?? '',
      points,
    }));
  });
  if (!series.length) return null;
  const times = [...new Set(series.flatMap(line => [...line.points.keys()]))].sort((a, b) => a - b);
  return {
    timestamps: times,
    labels: times.map(time => formatTimestampLabel(new Date(time).toISOString())),
    series: series.map(({ name, points, source, unit }) => ({
      name, source, unit, values: times.map(time => points.get(time) ?? null),
    })),
  };
}

const reviewedMetrics: Record<string, { label: string; description: string; service: string }> = {
  'processing.queued': { label: 'Tarefas na fila', service: 'BigQuery',
    description: 'Soma das filas por estado pendente. O cartão usa a média do último intervalo observado.' },
  'processing.running': { label: 'Tarefas em execução', service: 'BigQuery',
    description: 'Soma das tarefas em execução. O cartão usa a média do último intervalo observado.' },
  'processing.processing-time': { label: 'Duração média das consultas', service: 'BigQuery',
    description: 'Média das consultas concluídas com sucesso, ponderada pelo número de execuções observado.' },
  'processing.failures': { label: 'Consultas com falha', service: 'BigQuery',
    description: 'Soma das consultas com status de conclusão de erro nos intervalos observados.' },
  'sla.errors': { label: 'Erros HTTP 4xx / 5xx', service: 'Plataforma',
    description: 'A contagem HTTP disponível é específica dos serviços Cloud Run.' },
  'sla.peak': { label: 'Pico observado de CPU', service: 'Compute Engine',
    description: 'Maior uso de CPU entre as VMs e os intervalos com amostras na janela selecionada.' },
  'sla.growth': { label: 'Crescimento do tráfego', service: 'Plataforma',
    description: 'A comparação de tráfego disponível é específica dos serviços Cloud Run.' },
};

const monitoredServices: Record<string, string> = {
  database: 'Cloud SQL', cloud: 'Compute Engine', storage: 'Cloud Storage',
  processing: 'BigQuery', tokens: 'Vertex AI',
};

/**
 * Return a copy of the dashboard sections with live backend readings applied.
 * Any metric without a matching backend field keeps its demo value.
 */
export function applyOverviewToSections(
  sections: SectionData[],
  overview: OverviewResponse | null,
): SectionData[] {
  if (!overview) return sections;

  return sections.map((section) => {
    const metrics = section.metrics.map((metric) => {
      const reading = getMetricReading(overview, section.id, metric.id);
      if (!reading) return metric;

      const alert = overview.active_alerts.find(
        (item) => item.metric_id === `${section.id}.${metric.id}` ||
          item.metric_id === `${section.id}.${METRIC_KEYS[section.id]?.[metric.id]}`,
      );

      const isAvailable = reading.available !== false;
      const source = overview.data_source === 'demo' ? 'demo' : reading.source ?? 'gcp';
      const isCost = (section.id === 'cloud' && metric.id === 'cost') || (section.id === 'tokens' && metric.id === 'model-cost');

      const isDemo = source === 'demo';
      const isGcp = !isDemo && reading.technical_source === 'gcp';
      const type = isGcp ? reading.gcp_metric_types?.[0] : undefined;
      const reviewed = isGcp ? reviewedMetrics[`${section.id}.${metric.id}`] : undefined;
      const isAvailability = section.id === 'sla' && metric.id === 'availability';
      const metadata = reading.metadata;

      return {
        ...metric,
        ...(reviewed && { description: reviewed.description }),
        ...(isAvailability && isGcp && {
          description: 'Média das leituras por alvo e intervalo observado. O SLI por serviço Cloud Run usa a proporção de sondagens bem-sucedidas.',
        }),
        monitoredService: !isGcp ? undefined : isAvailability ? availabilityScope(type) : reviewed?.service ?? monitoredServices[section.id],
        metricType: isDemo ? undefined : type,
        windowStart: typeof metadata.window_start === 'string' ? metadata.window_start : undefined,
        windowEnd: typeof metadata.window_end === 'string' ? metadata.window_end : undefined,
        collectedAt: typeof metadata.collected_at === 'string' ? metadata.collected_at : undefined,
        observedBuckets: typeof metadata.observed_buckets === 'number' ? metadata.observed_buckets : undefined,
        sampleCount: typeof metadata.sample_count === 'number' ? metadata.sample_count : undefined,
        label: isCost && source !== 'demo'
          ? source === 'estimated'
            ? metric.id === 'cost' ? 'Custo estimado' : 'Custo estimado por modelo'
            : metric.id === 'cost' ? 'Custo de infraestrutura' : 'Custo por modelo'
          : reviewed?.label ?? (isAvailability && !isDemo ? 'Disponibilidade média observada' : metric.label),
        unit: reading.unit,
        value: isAvailable
          ? reading.unit === '%' && ((section.id === 'sla' && metric.id === 'availability') || (section.id === 'cloud' && metric.id === 'uptime'))
            ? formatAvailabilityPercent(reading.current_value)
            : formatMetricValue(reading)
          : 'Indisponível',
        change: isAvailable ? formatChange(reading) : '—',
        trend: isAvailable ? trendOf(reading) : 'flat',
        severity: isAvailable && source !== 'estimated' ? severityOf(reading) : undefined,
        action: isAvailable ? alert?.suggested_action ?? (source === 'demo' ? metric.action : undefined) : undefined,
        isLive: true,
        technicalSource: reading.technical_source,
        available: isAvailable,
        source,
        provider: source !== 'demo' && typeof reading.metadata.provider === 'string'
          ? reading.metadata.provider : !isDemo && type ? 'Cloud Monitoring' : undefined,
        reason: reading.reason ?? null,
        timestamps:
          reading.time_series.length > 0
            ? reading.time_series.map((point) => point.timestamp)
            : reading.timestamps,
        series:
          reading.time_series.length > 0
            ? reading.time_series.map((point) => point.value)
            : (source === 'demo' && isAvailable && !isCost ? metric.series : []),
        resources:
          reading.resources.length > 0
            ? reading.resources.map((resource) => ({
                name: resource.name,
                value: String(resource.value),
                detail: resource.detail ?? (resource.region ? `${resource.region}` : ''),
                severity: resource.severity ?? undefined,
                series: resource.series,
                timestamps: resource.timestamps,
              }))
            : [],
      } satisfies Metric;
    });

    return {
      ...section,
      metrics,

    };
  });
}

/** Convenience accessor for the platform availability KPI. */
export function getOverviewAvailability(overview: OverviewResponse | null): string | null {
  const reading = getCategoryReading(overview, 'sla', 'availability_percent');
  return reading?.available && (overview?.data_source === 'demo' || reading.source === 'gcp' || reading.source === 'cache')
    ? formatAvailabilityPercent(reading.current_value) : null;
}

/** Convenience accessor for the platform availability change KPI. */
export function getOverviewAvailabilityChange(overview: OverviewResponse | null): string | null {
  const reading = getCategoryReading(overview, 'sla', 'availability_percent');
  return reading ? formatChange(reading) : null;
}

export function getOverviewApiSuccess(overview: OverviewResponse | null): MetricReadingDto | null {
  if (overview?.data_source === 'demo') return null;
  const reading = getCategoryReading(overview, 'sla', 'api_success_percent');
  return reading?.available && (reading.source === 'gcp' || reading.source === 'cache') ? reading : null;
}

/** Reports sample provenance independently of the availability percentage. */
export function getOverviewTelemetryStatus(overview: OverviewResponse | null, range?: CalendarRange): 'gcp' | 'cache' | null {
  if (!overview || overview.data_source === 'demo') return null;
  const start = range ? Date.parse(range.startTime) : 0;
  const end = range ? Date.parse(range.endTime) : 0;
  let hasCachedSamples = false;
  for (const [section, fields] of Object.entries(METRIC_KEYS)) {
    const keys = Object.values(fields);
    if (section === 'sla' && range) keys.push('api_success_percent');
    for (const key of keys) {
      const reading = getCategoryReading(overview, section, key);
      if (!reading?.available || !reading.time_series.length) continue;
      if (range && !reading.time_series.some(point => {
        const timestamp = Date.parse(point.timestamp);
        return timestamp >= start && timestamp <= end;
      })) continue;
      if (reading.source === 'gcp') return 'gcp';
      if (reading.source === 'cache') hasCachedSamples = true;
    }
  }
  return hasCachedSamples ? 'cache' : null;
}

export function countOverviewCollectionFailures(overview: OverviewResponse | null): number {
  if (!overview || overview.data_source === 'demo') return 0;
  const failed = Object.entries(METRIC_KEYS).flatMap(([section, fields]) =>
    Object.values(fields).filter(key => getCategoryReading(overview, section, key)?.metadata.collection_failed === true),
  );
  return failed.length + Number(getCategoryReading(overview, 'sla', 'api_success_percent')?.metadata.collection_failed === true);
}
