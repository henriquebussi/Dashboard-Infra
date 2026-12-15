/**
 * GCP FinOps Observatory — Live Metrics React Hook
 *
 * useGcpMetrics(category, env, period)
 *   - Fetches live GCP data from the backend on mount.
 *   - Auto-polls every VITE_METRICS_POLL_MS milliseconds (default 30 s).
 *   - Exposes errors without substituting demonstration data.
 *   - Exposes { data, loading, error, stale, refetch }.
 *
 * useGcpHealth()
 *   - Fetches the combined cache + GCP circuit-breaker health snapshot.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getMetricCatalog,
  fetchErrorLogs,
  fetchGcpHealth,
  fetchGcpMetrics,
  fetchGcpResources,
  fetchOverview,
  fetchSlowQueries,
  fetchTokenUsage,
  type Environment,
  type ErrorLogResponse,
  type GcpHealthResponse,
  type GcpMetricsResponse,
  type GcpResourceMetadata,
  type MetricCategory,
  type OverviewResponse,
  type OverviewOptions,
  type Period,
  type SlowQueryResponse,
  type TokenUsageResponse,
} from '@/lib/api';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const POLL_MS = Number(import.meta.env.VITE_METRICS_POLL_MS ?? 30_000);

// ---------------------------------------------------------------------------
// Generic async-state hook
// ---------------------------------------------------------------------------

interface AsyncState<T> {
  data: T | null;
  loading: boolean;
  /** True when a previous response is retained during or after a failed refresh. */
  stale: boolean;
  error: Error | null;
}

export function useAsyncPoll<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  pollMs: number,
  deps: unknown[],
  enabled = true,
): AsyncState<T> & { refetch: () => void } {
  // Associate data with its request scope before effects run after a filter change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const scope = useMemo(() => ({}), [...deps, enabled]);
  const [state, setState] = useState<(AsyncState<T> & { scope: object }) | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mountedRef = useRef(true);

  const execute = useCallback(
    async (isBackground = false) => {
      if (!mountedRef.current || !enabled) return;

      if (isBackground && abortRef.current && !abortRef.current.signal.aborted) return;
      // Cancel any in-flight request.
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setState(previous => {
        const data = previous?.scope === scope ? previous.data : null;
        return {
          scope, data,
          loading: !isBackground || data === null,
          stale: data !== null,
          error: previous?.scope === scope ? previous.error : null,
        };
      });

      try {
        const data = await fetcher(controller.signal);
        if (!mountedRef.current || controller.signal.aborted) return;
        setState({ scope, data, loading: false, stale: false, error: null });
      } catch (err) {
        if (!mountedRef.current || controller.signal.aborted) return;
        const error = err instanceof Error ? err : new Error(String(err));
        setState(previous => {
          const data = previous?.scope === scope ? previous.data : null;
          return { scope, data, loading: false, stale: data !== null, error };
        });
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scope, enabled],
  );

  // Initial fetch + re-fetch when deps change.
  useEffect(() => {
    mountedRef.current = true;

    if (!enabled) {
      setState(null);
      return () => {
        mountedRef.current = false;
        abortRef.current?.abort();
        if (timerRef.current) clearInterval(timerRef.current);
      };
    }

    execute(false);

    if (pollMs > 0) {
      timerRef.current = setInterval(() => execute(true), pollMs);
    }

    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      if (timerRef.current) clearInterval(timerRef.current);
    };
    // execute changes when deps change, so this is correct.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [execute, pollMs, enabled]);

  return {
    ...(state?.scope === scope ? state : { data: null, loading: enabled, stale: false, error: null }),
    refetch: () => {
      if (enabled) execute(false);
    },
  };
}

// ---------------------------------------------------------------------------
// useGcpMetrics
// ---------------------------------------------------------------------------

export interface UseGcpMetricsResult extends AsyncState<GcpMetricsResponse> {
  refetch: () => void;
  /** True when the GCP payload is degraded/unavailable */
  isMock: boolean;
}

export function useGcpMetrics(
  category: MetricCategory,
  env: Environment,
  period: Period,
  enabled = true,
): UseGcpMetricsResult {
  // Map frontend environment labels to backend enum values.
  const backendEnv = envToBackend(env);

  const result = useAsyncPoll(
    signal => fetchGcpMetrics(category, backendEnv, period, {}, signal),
    POLL_MS,
    [category, backendEnv, period],
    enabled,
  );

  const isMock = result.data?.degraded === true;
  return { ...result, isMock };
}

// Project telemetry and the explorer share the first active page per environment.
export function useActiveCatalog(env: Environment, enabled: boolean) {
  return useAsyncPoll(signal => getMetricCatalog(env, true, signal), 0, [env], enabled);
}

// ---------------------------------------------------------------------------
// useOverview — aggregated backend dashboard payload
// ---------------------------------------------------------------------------

export interface UseOverviewResult extends AsyncState<OverviewResponse> {
  refetch: () => void;
}

/**
 * Fetch `/api/v1/metrics/overview` for the current environment/period.
 */
export function useOverview(
  env: Environment,
  period: Period,
  options: OverviewOptions = {},
  enabled = true,
  pollMs = 30_000,
): UseOverviewResult {
  return useAsyncPoll(
    signal => fetchOverview(env, period, options, signal),
    pollMs,
    [env, period, options.service, options.resourceId, options.bucket, options.source,
      options.range?.startTime, options.range?.endTime],
    enabled,
  );
}

// ---------------------------------------------------------------------------
// useGcpResources — dynamic inventory extracted from metric labels
// ---------------------------------------------------------------------------

export interface UseGcpResourcesResult extends AsyncState<GcpResourceMetadata[]> {
  refetch: () => void;
}

export function useGcpResources(
  options: { env?: Environment; service?: string; search?: string } = {},
  enabled = true,
  pollMs = 60_000,
): UseGcpResourcesResult {
  return useAsyncPoll(
    signal => fetchGcpResources(options, signal),
    pollMs,
    [options.env, options.service, options.search],
    enabled,
  );
}

// ---------------------------------------------------------------------------
// useSlowQueries — Cloud SQL slow query logs
// ---------------------------------------------------------------------------

export interface UseSlowQueriesResult extends AsyncState<SlowQueryResponse> {
  refetch: () => void;
}

export function useSlowQueries(
  env: Environment,
  options: { hours?: number; thresholdMs?: number; databaseId?: string; ttl?: number } = {},
  enabled = true,
  pollMs = 60_000,
): UseSlowQueriesResult {
  const backendEnv = envToBackend(env);
  return useAsyncPoll(
    signal => fetchSlowQueries(backendEnv, options, signal),
    pollMs,
    [backendEnv, options.hours, options.thresholdMs, options.databaseId],
    enabled,
  );
}

// ---------------------------------------------------------------------------
// useGcpErrors — bounded Cloud Logging error stream
// ---------------------------------------------------------------------------

export interface UseGcpErrorsResult extends AsyncState<ErrorLogResponse> {
  refetch: () => void;
}

export function useGcpErrors(
  env: Environment,
  options: { hours?: number; maxEntries?: number; serviceFilter?: string } = {},
  enabled = true,
  pollMs = 60_000,
): UseGcpErrorsResult {
  const backendEnv = envToBackend(env);
  return useAsyncPoll(
    signal => fetchErrorLogs(backendEnv, options, signal),
    pollMs,
    [backendEnv, options.hours, options.maxEntries, options.serviceFilter],
    enabled,
  );
}

// ---------------------------------------------------------------------------
// useTokenUsage — Vertex AI token usage events
// ---------------------------------------------------------------------------

export interface UseTokenUsageResult extends AsyncState<TokenUsageResponse> {
  refetch: () => void;
}

export function useTokenUsage(
  env: Environment,
  hours = 24,
  ttl = 120,
  enabled = true,
  pollMs = 60_000,
): UseTokenUsageResult {
  const backendEnv = envToBackend(env);
  return useAsyncPoll(
    signal => fetchTokenUsage(backendEnv, hours, ttl, signal),
    pollMs,
    [backendEnv, hours, ttl],
    enabled,
  );
}

// ---------------------------------------------------------------------------
// useGcpHealth
// ---------------------------------------------------------------------------

export interface UseGcpHealthResult extends AsyncState<GcpHealthResponse> {
  refetch: () => void;
}

export function useGcpHealth(
  pollMs = 60_000,
  enabled = true,
): UseGcpHealthResult {
  return useAsyncPoll(fetchGcpHealth, pollMs, [], enabled);
}

// ---------------------------------------------------------------------------
// Utility
// ---------------------------------------------------------------------------

/** Map the Portuguese UI environment labels to backend Environment enum values. */
export function envToBackend(env: string): Environment {
  if (env === 'Produção' || env === 'PROD') return 'PROD';
  if (env === 'Homologação' || env === 'STAGING') return 'STAGING';
  return 'DEV';
}

/** Map backend Period string to frontend Period type */
export function periodToBackend(period: string): Period {
  if (period === '1h' || period === '24h' || period === '7d' || period === '30d') return period;
  return '24h';
}

/**
 * Extract a flat array of { timestamp, value } points from a GcpMetricsResponse
 * for a specific metric name, averaging across all label-sets (instances).
 */
export function extractSeries(
  data: GcpMetricsResponse | null,
  metricName: string,
): Array<{ timestamp: string; value: number }> {
  if (!data) return [];
  const raw = data.metrics[metricName];
  if (!raw || 'error' in raw) return [];
  const seriesList = raw as import('@/lib/api').MetricSeriesDto[];
  if (seriesList.length === 0) return [];

  // Build a map of timestamp → averaged value across all label-sets.
  const buckets = new Map<string, { sum: number; count: number }>();
  for (const s of seriesList) {
    for (const pt of s.points) {
      const bucket = buckets.get(pt.timestamp) ?? { sum: 0, count: 0 };
      bucket.sum += pt.value;
      bucket.count += 1;
      buckets.set(pt.timestamp, bucket);
    }
  }

  return [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([timestamp, { sum, count }]) => ({ timestamp, value: sum / count }));
}
