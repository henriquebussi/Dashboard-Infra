/**
 * GCP FinOps Observatory — Typed API Client
 *
 * Thin fetch wrapper that:
 *  - Reads VITE_API_BASE_URL from env (empty = same-origin, Vite proxies /api in dev)
 *  - Sends the browser session cookie
 *  - Maps all HTTP 4xx/5xx responses to typed ApiError exceptions
 *  - Provides typed helpers for every backend endpoint
 */

import type { CalendarRange } from './calendarRange';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';
export const SESSION_EXPIRED_EVENT = 'sb100:session-expired';
let sessionRevision = 0;

// ---------------------------------------------------------------------------
// Error type
// ---------------------------------------------------------------------------

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly detail: string,
  ) {
    super(`API ${status}: ${detail}`);
    this.name = 'ApiError';
  }
}

// ---------------------------------------------------------------------------
// Core fetch wrapper
// ---------------------------------------------------------------------------

async function apiResponse(path: string, init: RequestInit = {}) {
  const url = `${BASE_URL}/api/v1${path}`;
  const revision = sessionRevision;
  const res = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init.method && init.method !== 'GET' ? { 'X-Dashboard-Session': '1' } : {}),
      ...(init.headers ?? {}),
    },
  });

  if (!res.ok) {
    if (res.status === 401 && path !== '/session' && revision === sessionRevision && !init.signal?.aborted) {
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
    }
    let detail = res.statusText;
    try {
      const body = (await res.json()) as { detail?: string };
      if (body.detail) detail = body.detail;
    } catch {
      // ignore parse failure — keep statusText
    }
    throw new ApiError(res.status, detail);
  }

  return res;
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  return (await apiResponse(path, init)).json() as Promise<T>;
}

export async function downloadSnapshot(format: string, snapshot: {
  title: string; scope: string; statistics: {
    name: string; value: string; unit: string; source: string; context?: string;
    points: {label: string; value: number}[];
  }[];
}) {
  const response = await apiResponse(`/export/snapshot?format=${format}`, {
    method: 'POST', body: JSON.stringify(snapshot),
  });
  return response.blob();
}

// ---------------------------------------------------------------------------
// Response types (mirrors backend Pydantic schemas)
// ---------------------------------------------------------------------------

export type Environment = 'PROD' | 'STAGING' | 'DEV';
export type Period = '1h' | '24h' | '7d' | '30d';
export type { CalendarRange } from './calendarRange';

export type OverviewOptions = {
  service?: string;
  resourceId?: string;
  bucket?: string;
  source?: string;
  range?: CalendarRange;
};
export type Bucket = 'auto' | '1m' | '5m' | '15m' | '1h' | '6h';
export type MetricCategory = 'cloud' | 'database' | 'storage' | 'processing' | 'tokens' | 'sla';

export interface TimeSeriesPoint {
  timestamp: string;
  value: number;
  labels: Record<string, string>;
}

export type TechnicalSource = 'internal-server' | 'qdrant' | 'gcp' | 'local-tokens' | 'aws';
export type MetricProvenance = 'gcp' | 'cache' | 'demo' | 'estimated' | 'unavailable';
export type CostValue = { currency: 'USD' | 'BRL'; amount: number | null };

/** Metric reading returned by the aggregated overview endpoint. */
export interface MetricReadingDto {
  technical_source?: TechnicalSource;
  cost?: CostValue | null;
  current_value: number;
  unit: string;
  status: 'HEALTHY' | 'WARNING' | 'CRITICAL';
  time_series: Array<{ timestamp: string; value: number }>;
  change_percentage?: number | null;
  trend?: 'up' | 'down' | 'flat' | null;
  min_value?: number | null;
  max_value?: number | null;
  avg_value?: number | null;
  available?: boolean;
  source?: MetricProvenance;
  reason?: string | null;
  bucket_seconds?: number | null;
  gcp_metric_types?: string[];
  timestamps?: string[];
  resources: Array<{
    name: string;
    region?: string | null;
    value: string | number;
    detail?: string;
    severity?: 'warning' | 'critical' | null;
    labels?: Record<string, string>;
    series?: number[];
    timestamps?: string[];
  }>;
  metadata: Record<string, unknown>;
}

export interface MetricSeriesDto {
  metric_type: string;
  category: string;
  metric_name: string;
  unit: string;
  aggregated_avg: number;
  aggregated_max: number;
  aggregated_min: number;
  fetched_at: string;
  points: TimeSeriesPoint[];
}

export interface GcpResourceMetadata {
  name: string;
  env: Environment;
  service: string;
  region: string;
  resource_type: string;
  labels: Record<string, string>;
  metric_count: number;
}

export interface GcpMetricsResponse {
  category: string;
  period: string;
  metrics: Record<string, MetricSeriesDto[] | { error: string }>;
  errors?: string[];
  /** Present only when the GCP circuit breaker is open */
  degraded?: boolean;
  error?: string;
  /** Where the payload came from: fresh GCP call, Redis cache, or failure. */
  data_source?: 'live' | 'cache' | 'offline';
}

export interface TokenUsageEntry {
  timestamp: string | null;
  severity: string;
  resource_type: string | null;
  labels: Record<string, string>;
  payload: Record<string, unknown>;
}

export interface TokenUsageResponse {
  query_type: 'token_usage';
  total_count: number;
  capped?: boolean;
  estimated?: boolean;
  error?: string | null;
  fetched_at: string;
  entries: TokenUsageEntry[];
}

export interface SlowQueryEntry {
  timestamp: string | null;
  severity: string;
  database_id: string | null;
  duration_ms: number | null;
  query_text: string;
  labels: Record<string, string>;
}

export interface SlowQueryResponse {
  query_type: 'slow_queries';
  total_count: number;
  capped?: boolean;
  estimated?: boolean;
  error?: string | null;
  fetched_at: string;
  entries: SlowQueryEntry[];
}

export interface ErrorLogEntry {
  timestamp: string | null;
  severity: string;
  resource_type: string | null;
  resource_labels?: Record<string, string>;
  message: string;
  labels: Record<string, string>;
}

export interface ErrorLogResponse {
  query_type: 'error_logs';
  total_count: number;
  capped?: boolean;
  estimated?: boolean;
  error?: string | null;
  fetched_at: string;
  entries: ErrorLogEntry[];
}

export interface GcpHealthResponse {
  service: string;
  gcp: {
    monitoring_sdk_available: boolean;
    logging_sdk_available: boolean;
    monitoring_state: string;
    logging_state: string;
    active_project_id: string;
    project_map: Record<string, string>;
    environment_scope: string;
    missing_permissions: string[];
    gcp_circuit_state: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
    project_id: string;
  };
  cache: {
    redis_alive: boolean;
    circuit_state: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
    ping_latency_ms: number | null;
    prewarm_registered_keys: number;
    prewarm_keys: string[];
  };
}

export interface OverviewAlert {
  metric_id: string;
  current_value: number;
  severity: 'WARNING' | 'CRITICAL';
  suggested_action: string;
  rule_id: string;
  resource_id: string;
  triggered_at: string;
  is_acknowledged: boolean;
}

export interface OverviewCategory {
  resource_id: string;
  environment: string;
  timestamp: string;
  [metricName: string]: unknown;
}

export interface OverviewResponse {
  filter_params: {
    period: string;
    env: string;
    service: string | null;
    resource: string | null;
    start_time: string | null;
    end_time: string | null;
    bucket?: string | null;
    source?: string | null;
  };
  database: OverviewCategory;
  cloud: OverviewCategory;
  storage: OverviewCategory;
  processing: OverviewCategory;
  tokens: OverviewCategory;
  sla: OverviewCategory;
  active_alerts: OverviewAlert[];
  data_source?: MetricProvenance;
  generated_at?: string;
  monitoring_summary?: {
    health: 'HEALTHY' | 'WARNING' | 'CRITICAL' | 'NO_COVERAGE';
    observed: number;
    total: number;
    failed: number;
    collection: 'complete' | 'partial' | 'no_samples' | 'failed' | 'demo';
  };
  bucket_seconds?: number;
  environment_scope?: string | null;
  warnings?: string[];
}

export interface CacheFlushResponse {
  flushed: boolean;
  keys_deleted: number;
  pattern: string;
  flushed_by: string;
}

export interface PrewarmResponse {
  prewarmed: boolean;
  keys_warmed: number;
  cache_keys: string[];
  triggered_by: string;
}

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

/** GET /api/v1/metrics/overview */
export function fetchOverview(
  env: Environment,
  period: Period,
  options: OverviewOptions = {},
  signal?: AbortSignal,
): Promise<OverviewResponse> {
  const params = new URLSearchParams({ env, period: options.range ? 'custom' : period });
  if (options.range) {
    params.set('start_time', options.range.startTime);
    params.set('end_time', options.range.endTime);
  }
  if (options.service) params.set('service', options.service);
  if (options.resourceId) params.set('resource', options.resourceId);
  if (options.bucket) params.set('bucket', options.bucket);
  if (options.source) params.set('source', options.source);
  return apiFetch(`/metrics/overview?${params}`, { signal });
}

/** GET /api/v1/gcp/resources */
export function fetchGcpResources(
  options: { env?: Environment; service?: string; search?: string } = {},
  signal?: AbortSignal,
): Promise<GcpResourceMetadata[]> {
  const params = new URLSearchParams();
  if (options.env) params.set('env', options.env);
  if (options.service) params.set('service', options.service);
  if (options.search) params.set('search', options.search);
  const q = params.toString();
  return apiFetch(`/gcp/resources${q ? `?${q}` : ''}`, { signal });
}

/** GET /api/v1/gcp/logs/errors */
export function fetchErrorLogs(
  env: Environment,
  options: { hours?: number; maxEntries?: number; serviceFilter?: string } = {},
  signal?: AbortSignal,
): Promise<ErrorLogResponse> {
  const params = new URLSearchParams({ env });
  if (options.hours) params.set('hours', String(options.hours));
  if (options.maxEntries) params.set('max_entries', String(options.maxEntries));
  if (options.serviceFilter) params.set('service_filter', options.serviceFilter);
  return apiFetch(`/gcp/logs/errors?${params}`, { signal });
}

/** GET /api/v1/alerts/active */
export function fetchActiveAlerts(
  options: {
    severity?: 'WARNING' | 'CRITICAL';
    resourceId?: string;
    isAcknowledged?: boolean;
  } = {},
): Promise<OverviewAlert[]> {
  const params = new URLSearchParams();
  if (options.severity) params.set('severity', options.severity);
  if (options.resourceId) params.set('resource', options.resourceId);
  if (options.isAcknowledged !== undefined) {
    params.set('is_acknowledged', String(options.isAcknowledged));
  }
  const query = params.toString();
  return apiFetch(`/alerts/active${query ? `?${query}` : ''}`);
}

/** GET /api/v1/gcp/metrics/{category} */
export function fetchGcpMetrics(
  category: MetricCategory,
  env: Environment,
  period: Period,
  options: {
    ttl?: number;
    instanceId?: string;
    databaseId?: string;
    bucketName?: string;
  } = {},
  signal?: AbortSignal,
): Promise<GcpMetricsResponse> {
  const params = new URLSearchParams({ env, period });
  if (options.ttl !== undefined) params.set('ttl', String(options.ttl));
  if (options.instanceId) params.set('instance_id', options.instanceId);
  if (options.databaseId) params.set('database_id', options.databaseId);
  if (options.bucketName) params.set('bucket_name', options.bucketName);
  return apiFetch(`/gcp/metrics/${category}?${params}`, { signal });
}

/** GET /api/v1/gcp/metrics/tokens/usage */
export function fetchTokenUsage(
  env: Environment,
  hours = 24,
  ttl = 120,
  signal?: AbortSignal,
): Promise<TokenUsageResponse> {
  return apiFetch(`/gcp/metrics/tokens/usage?env=${env}&hours=${hours}&ttl=${ttl}`, { signal });
}

/** GET /api/v1/gcp/metrics/database/slow-queries */
export function fetchSlowQueries(
  env: Environment,
  options: { hours?: number; thresholdMs?: number; databaseId?: string; ttl?: number } = {},
  signal?: AbortSignal,
): Promise<SlowQueryResponse> {
  const params = new URLSearchParams({ env });
  if (options.hours) params.set('hours', String(options.hours));
  if (options.thresholdMs) params.set('threshold_ms', String(options.thresholdMs));
  if (options.databaseId) params.set('database_id', options.databaseId);
  if (options.ttl) params.set('ttl', String(options.ttl));
  return apiFetch(`/gcp/metrics/database/slow-queries?${params}`, { signal });
}

/** GET /api/v1/gcp/health */
export function fetchGcpHealth(signal?: AbortSignal): Promise<GcpHealthResponse> {
  return apiFetch('/gcp/health', { signal });
}

/** POST /api/v1/gcp/cache/flush */
export function flushCache(pattern = 'metrics:*'): Promise<CacheFlushResponse> {
  return apiFetch(`/gcp/cache/flush?pattern=${encodeURIComponent(pattern)}`, { method: 'POST' });
}

/** POST /api/v1/gcp/cache/prewarm */
export function prewarmCache(options: {
  environments?: string[];
  categories?: string[];
  periods?: string[];
} = {}): Promise<PrewarmResponse> {
  const params = new URLSearchParams();
  (options.environments ?? ['PROD', 'STAGING']).forEach((e) => params.append('environments', e));
  (options.categories ?? ['cloud', 'database', 'storage']).forEach((c) =>
    params.append('categories', c),
  );
  (options.periods ?? ['1h', '24h']).forEach((p) => params.append('periods', p));
  return apiFetch(`/gcp/cache/prewarm?${params}`, { method: 'POST' });
}

export interface CatalogMetric { type: string; name: string; unit: string }
export interface CatalogPage {
  project: string;
  start: string;
  scope: string;
  warning: string | null;
  series: Array<{
    unit?: string;
    resource: { type: string; labels?: Record<string, string> };
    metric: { labels?: Record<string, string> };
    points: Array<{ interval: { end_time: string }; value: Record<string, unknown> }>;
  }>;
  end: string;
  next_page_token: string;
  warnings: string[];
}

export function getMetricCatalog(env: Environment, activeOnly: boolean, signal: AbortSignal, pageToken = '') {
  const params = new URLSearchParams({ env, active_only: String(activeOnly), page_token: pageToken });
  return apiFetch<{ project: string; scope: string; warning: string | null;
    metrics: CatalogMetric[]; next_page_token: string }>(`/gcp/catalog?${params}`, { signal });
}

export function getCatalogSeries(env: Environment, period: Period, type: string,
                                 cursor: { end: string; token: string } | null, signal: AbortSignal,
                                 range?: CalendarRange) {
  const params = new URLSearchParams({ env, period: range ? 'custom' : period, metric_type: type });
  if (range) {
    params.set('start_time', range.startTime);
    params.set('end', range.endTime);
  }
  if (cursor) {
    params.set('end', cursor.end);
    params.set('page_token', cursor.token);
  }
  return apiFetch<CatalogPage>(`/gcp/catalog/series?${params}`, { signal });
}

interface QdrantObservation {
  technical_source: 'qdrant';
  observed_at: string;
}

export interface QdrantCollections extends QdrantObservation {
  provider: string;
  collections: number;
  collection_names: string[];
}

export interface QdrantCollectionMetrics extends QdrantObservation {
  name: string;
  status: string | null;
  optimizer_status: string | null;
  points_count: number | null;
  indexed_vectors_count: number | null;
  segments_count: number | null;
  shard_number?: number | null;
  replication_factor?: number | null;
  indexed_payload_fields?: number | null;
  dense_vectors?: { name: string | null; size: number; distance: string }[] | null;
  sparse_vector_count?: number | null;
}

export function fetchQdrantMetrics(env: Environment, signal: AbortSignal) {
  return apiFetch<QdrantCollections>(`/qdrant/metrics?env=${env}`, { signal });
}

export function fetchQdrantCollectionMetrics(env: Environment, name: string, signal: AbortSignal) {
  const params = new URLSearchParams({ env, name });
  return apiFetch<QdrantCollectionMetrics>(`/qdrant/metrics/collection?${params}`, { signal });
}

export type Session = { email: string; role: 'INFRA_ADMIN' | 'VIEW_ONLY' };

async function fetchSession(init: RequestInit) {
  const session = await apiFetch<Session>('/session', init);
  if (typeof session?.email !== 'string' || !['INFRA_ADMIN', 'VIEW_ONLY'].includes(session.role)) {
    throw new SyntaxError('Resposta inválida da API de sessão');
  }
  return session;
}

export function getSession(signal = AbortSignal.timeout(5000)) {
  return fetchSession({ signal });
}

export async function loginSession(email: string, password: string) {
  const session = await fetchSession({ method: 'POST', body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(10000) });
  sessionRevision++;
  return session;
}

export async function logoutSession() {
  await apiResponse('/session', { method: 'DELETE', signal: AbortSignal.timeout(5000) });
  sessionRevision++;
}

export type MetricThreshold = {
  metric_name: string;
  operator: string;
  warning_threshold: number;
  critical_threshold: number;
};

export function resetMetricThreshold(metricName: string) {
  return apiFetch<MetricThreshold | null>(`/thresholds/${encodeURIComponent(metricName)}`, { method: 'DELETE' });
}

export function getMetricThresholds() {
  return apiFetch<MetricThreshold[]>('/thresholds');
}

export function saveMetricThreshold(config: MetricThreshold) {
  return apiFetch<MetricThreshold>('/thresholds', {method: 'POST', body: JSON.stringify(config)});
}

export type ConfigurationAuditEntry = {
  log_id: string;
  user_id: string;
  timestamp: string;
  action_type: string;
  previous_value: MetricThreshold | null;
  new_value: MetricThreshold;
};

export function getThresholdHistory(metricName: string, offset: number, signal: AbortSignal) {
  const params = new URLSearchParams({
    targeted_metric: metricName,
    exact_metric: 'true',
    offset: String(offset),
  });
  return apiFetch<ConfigurationAuditEntry[]>(`/audit-logs?${params}`, {signal});
}

export type ReportSchedule = {
  id: string;
  recipient: string;
  frequency: 'daily' | 'weekly' | 'monthly';
  environment: 'PROD' | 'STAGING' | 'DEV';
  period: '24h' | '7d' | '30d';
  format: 'csv' | 'xlsx' | 'pdf';
  next_run: string;
  last_run: string | null;
  last_status: string | null;
};

export type ReportScheduleInput = Pick<ReportSchedule, 'recipient' | 'frequency' | 'environment' | 'period' | 'format'>;

export function listReportSchedules(signal?: AbortSignal) {
  return apiFetch<ReportSchedule[]>('/reports/schedules', { signal });
}

export function getReportDeliveryStatus() {
  return apiFetch<{ configured: boolean }>('/reports/schedules/delivery');
}

export function createReportSchedule(config: ReportScheduleInput) {
  return apiFetch<{id: string}>('/reports/schedules', {method: 'POST', body: JSON.stringify(config)});
}

export function deleteReportSchedule(id: string) {
  return apiResponse(`/reports/schedules/${encodeURIComponent(id)}`, {method: 'DELETE'});
}

export async function downloadPerformanceReport(environment: string, period: string, format: string) {
  const query = new URLSearchParams({environment, period, format});
  return (await apiResponse(`/reports/download?${query}`)).blob();
}

export type DashboardAccount = {email: string; role: 'VIEW_ONLY' | 'INFRA_ADMIN'};

export function listAccounts() {
  return apiFetch<DashboardAccount[]>('/accounts');
}

export function saveAccount(account: DashboardAccount, password: string, original?: string) {
  return apiFetch<DashboardAccount>(original ? `/accounts/${encodeURIComponent(original)}` : '/accounts', {
    method: original ? 'PUT' : 'POST',
    body: JSON.stringify({...account, password: password || undefined}),
  });
}

export interface QdrantPerformance extends QdrantObservation {
  responses: number;
  average_latency_ms: number | null;
}

export function fetchQdrantPerformance(env: Environment, signal: AbortSignal) {
  return apiFetch<QdrantPerformance>(`/qdrant/metrics/performance?env=${env}`, { signal });
}

type ObservationState = 'observed' | 'no_data' | 'not_monitored' | 'unavailable';

export type ServiceObservation = {
  service: string | null;
  region: string | null;
  traffic: {
    state: ObservationState;
    requests: number | null;
    errors_4xx: number | null;
    errors_5xx: number | null;
    rate_4xx: number | null;
    rate_5xx: number | null;
    mean_per_minute: number | null;
    peak_per_minute: number | null;
    observed_minutes?: number | null;
    classified_requests?: number | null;
    last_sample_at?: string | null;
  };
  availability: {
    state: ObservationState;
    configured_checks: number | null;
    observed_checks?: number | null;
    passed: number | null;
    probes: number | null;
    percent: number | null;
  };
  growth: {
    days: number;
    observed_days?: number | null;
    state: ObservationState;
    current: number | null;
    previous: number | null;
    percent: number | null;
  }[];
};

type GcpObservability = {
  collected_at?: string | null;
  start: string;
  end: string;
  history_end: string;
  warning: string | null;
  source: 'gcp' | 'cache';
  unlinked_checks: number | null;
  total: ServiceObservation;
  services: ServiceObservation[];
};

export function fetchGcpObservability(env: Environment, period: Period, range: CalendarRange | undefined, signal: AbortSignal) {
  const params = new URLSearchParams({ env, period: range ? 'custom' : period });
  if (range) {
    params.set('start_time', range.startTime);
    params.set('end', range.endTime);
  }
  return apiFetch<GcpObservability>(`/gcp/observability?${params}`, { signal });
}
