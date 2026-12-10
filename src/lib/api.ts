/**
 * GCP FinOps Observatory — Typed API Client
 *
 * Thin fetch wrapper that:
 *  - Reads VITE_API_BASE_URL from env (empty = same-origin, Vite proxies /api in dev)
 *  - Sends the authenticated access token
 *  - Maps all HTTP 4xx/5xx responses to typed ApiError exceptions
 *  - Provides typed helpers for every backend endpoint
 */

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';
export const TOKEN_KEY = 'sb100.access';
export async function verifyAccess(authorization: string, signal = AbortSignal.timeout(5000)) {
  const session = await apiFetch<{email: string}>('/session', { signal, headers: {Authorization: authorization} });
  if (typeof session?.email !== 'string') throw new SyntaxError('Resposta inválida da API de sessão');
  return session;
}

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

export function isSessionApiUnavailable(error: unknown) {
  if (error instanceof ApiError) return error.status === 404 || error.status === 405 || error.status >= 500;
  return error instanceof TypeError || error instanceof SyntaxError ||
    (error instanceof DOMException && error.name === 'TimeoutError');
}

// ---------------------------------------------------------------------------
// Core fetch wrapper
// ---------------------------------------------------------------------------

async function apiResponse(path: string, init: RequestInit = {}) {
  const url = `${BASE_URL}/api/v1${path}`;
  const access = sessionStorage.getItem(TOKEN_KEY) ?? '';
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: access.startsWith('Basic ') ? access : 'Bearer ' + access,
      ...(init.headers ?? {}),
    },
  });

  if (!res.ok) {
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
    name: string; value: string; unit: string; source: string;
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
export type Bucket = 'auto' | '1m' | '5m' | '15m' | '1h' | '6h';
export type MetricCategory = 'cloud' | 'database' | 'storage' | 'processing' | 'tokens' | 'sla';

export interface TimeSeriesPoint {
  timestamp: string;
  value: number;
  labels: Record<string, string>;
}

/** Metric reading returned by the aggregated overview endpoint. */
export interface MetricReadingDto {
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
  source?: 'gcp' | 'cache' | 'demo' | 'unavailable' | 'estimated';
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
  data_source?: 'gcp' | 'cache' | 'demo' | 'unavailable' | 'estimated';
  generated_at?: string;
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
  options: { service?: string; resourceId?: string; bucket?: string; source?: string } = {},
  signal?: AbortSignal,
): Promise<OverviewResponse> {
  const params = new URLSearchParams({ env, period });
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
                                 cursor: { end: string; token: string } | null, signal: AbortSignal) {
  const params = new URLSearchParams({ env, period, metric_type: type });
  if (cursor) {
    params.set('end', cursor.end);
    params.set('page_token', cursor.token);
  }
  return apiFetch<CatalogPage>(`/gcp/catalog/series?${params}`, { signal });
}

export interface QdrantCollections {
  provider: string;
  collections: number;
  collection_names: string[];
  observed_at: string;
}

export interface QdrantCollectionMetrics {
  name: string;
  observed_at: string;
  status: string | null;
  optimizer_status: string | null;
  points_count: number | null;
  indexed_vectors_count: number | null;
  segments_count: number | null;
}

export function fetchQdrantMetrics(env: Environment, signal: AbortSignal) {
  return apiFetch<QdrantCollections>(`/qdrant/metrics?env=${env}`, { signal });
}

export function fetchQdrantCollectionMetrics(env: Environment, name: string, signal: AbortSignal) {
  const params = new URLSearchParams({ env, name });
  return apiFetch<QdrantCollectionMetrics>(`/qdrant/metrics/collection?${params}`, { signal });
}

export function getSession() {
  return apiFetch<{role: 'INFRA_ADMIN' | 'VIEW_ONLY'}>('/session');
}

export type MetricThreshold = {
  metric_name: string;
  operator: string;
  warning_threshold: number;
  critical_threshold: number;
};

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

export interface QdrantPerformance {
  observed_at: string;
  responses: number;
  average_latency_ms: number | null;
}

export function fetchQdrantPerformance(env: Environment, signal: AbortSignal) {
  return apiFetch<QdrantPerformance>(`/qdrant/metrics/performance?env=${env}`, { signal });
}
