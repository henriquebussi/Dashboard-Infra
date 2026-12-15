"""GCP FinOps Observatory - GCP Integration Service Module.

Provides a production-grade abstraction over:
  - Cloud Monitoring API v3 (MetricServiceClient) with roles/monitoring.viewer:
    - Structured metric ingestion across Compute Engine, Cloud SQL, Cloud Storage,
      BigQuery, and Vertex AI.
    - Dynamic alignment periods targeting 60-120 points per series.
    - Dual-window parallel processing for accurate change_percentage and trend.
    - Strict handling for INT64, DOUBLE, BOOL, and DISTRIBUTION types.
    - Concurrency control via asyncio.Semaphore, 429 exponential backoff,
      and in-flight query deduplication.
    - GCS daily snapshot awareness.
  - Cloud Logging API (Client) with roles/logging.viewer:
    - Cloud SQL slow-query logs, Vertex AI token logs, error logs (severity>=ERROR).
  - Metric-level Redis cache-aside caching (gcp:{project}:{metric_type}:{period}:{bucket}:{filter_hash}).
  - Zero synthetic data in Real mode: missing or degraded readings return
    available=False with explicit human-readable reason.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import os
import random
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from enum import Enum
from typing import Any, Callable, Coroutine, Dict, Iterator, List, Optional, Sequence, Tuple, Union

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Conditional GCP SDK imports
# ---------------------------------------------------------------------------

try:
    from google.api_core.exceptions import (
        Forbidden,
        GoogleAPICallError,
        NotFound,
        PermissionDenied,
        ResourceExhausted,
        ServiceUnavailable,
    )
    from google.cloud import monitoring_v3
    from google.cloud.monitoring_v3 import (
        Aggregation,
        ListTimeSeriesRequest,
        MetricServiceClient,
        TimeInterval,
    )
    from google.protobuf.timestamp_pb2 import Timestamp
    _MONITORING_AVAILABLE = True
except ImportError:
    _MONITORING_AVAILABLE = False
    GoogleAPICallError = Exception  # type: ignore[misc,assignment]
    ResourceExhausted = Exception   # type: ignore[misc,assignment]
    ServiceUnavailable = Exception  # type: ignore[misc,assignment]
    PermissionDenied = Exception    # type: ignore[misc,assignment]
    Forbidden = Exception           # type: ignore[misc,assignment]
    NotFound = Exception            # type: ignore[misc,assignment]
    monitoring_v3 = None            # type: ignore[assignment]
    logger.warning(
        "[GCPService] google-cloud-monitoring not installed. "
        "Real GCP mode will report metrics as unavailable."
    )

try:
    from google.cloud import logging as gcp_logging
    _LOGGING_AVAILABLE = True
except ImportError:
    _LOGGING_AVAILABLE = False
    gcp_logging = None  # type: ignore[assignment]
    logger.warning(
        "[GCPService] google-cloud-logging not installed. "
        "Log-based metrics will return empty results."
    )

from schemas import (
    AlertRule,
    AlertSeverity,
    CloudMetrics,
    DashboardFilterParams,
    DashboardMetricsPayload,
    DatabaseMetrics,
    Environment,
    GCPService,
    MetricReading,
    MetricStatus,
    MetricThresholdConfig,
    MetricUnit,
    ProcessingMetrics,
    ResourceBreakdownItem,
    SlaMetrics,
    StorageMetrics,
    ThresholdOperator,
    TimePeriod,
    TimeSeriesPoint,
    TokenUsageMetrics,
    TrendDirection,
)
from services.cache import RedisCache, _CircuitBreaker, _CircuitState
from services.log_service import GCPLogService
from services.metric_registry import (
    API_SUCCESS_DEFINITION,
    METRIC_DEFINITIONS,
    MetricDefinition,
    get_category_definitions,
    get_metric_definition,
)
from services.alerts import evaluate_local_alerts
from services.resource_inventory import resource_inventory

# ---------------------------------------------------------------------------
# Exceptions
# ---------------------------------------------------------------------------


class GCPServiceError(Exception):
    """Raised when a GCP API call fails and the circuit breaker is OPEN or degraded."""


class GCPQuotaExceededError(GCPServiceError):
    """Raised when Cloud Monitoring quota (429 / ResourceExhausted) is hit."""


# ---------------------------------------------------------------------------
# Metric Descriptor Registry (Backward Compatibility mapping)
# ---------------------------------------------------------------------------

METRIC_DESCRIPTORS: Dict[Tuple[str, str], str] = {
    ("cloud", "cpu_utilization"): "compute.googleapis.com/instance/cpu/utilization",
    ("cloud", "disk_read_bytes"): "compute.googleapis.com/instance/disk/read_bytes_count",
    ("cloud", "disk_write_bytes"): "compute.googleapis.com/instance/disk/write_bytes_count",
    ("cloud", "network_in"): "compute.googleapis.com/instance/network/received_bytes_count",
    ("cloud", "network_out"): "compute.googleapis.com/instance/network/sent_bytes_count",
    ("cloud", "uptime"): "compute.googleapis.com/instance/uptime",
    ("database", "queries"): "cloudsql.googleapis.com/database/mysql/queries",
    ("database", "connections"): "cloudsql.googleapis.com/database/network/connections",
    ("database", "cpu_utilization"): "cloudsql.googleapis.com/database/cpu/utilization",
    ("database", "memory_utilization"): "cloudsql.googleapis.com/database/memory/utilization",
    ("database", "disk_utilization"): "cloudsql.googleapis.com/database/disk/utilization",
    ("database", "replication_lag"): "cloudsql.googleapis.com/database/replication/replica_lag",
    ("storage", "total_bytes"): "storage.googleapis.com/storage/v2/total_bytes",
    ("storage", "bucket_bytes"): "storage.googleapis.com/storage/v2/total_bytes",
    ("storage", "request_count"): "storage.googleapis.com/storage/v2/request_count",
    ("storage", "received_bytes"): "storage.googleapis.com/network/received_bytes_count",
    ("storage", "sent_bytes"): "storage.googleapis.com/network/sent_bytes_count",
    ("processing", "bq_slots"): "bigquery.googleapis.com/slots/total_available",
    ("processing", "bq_job_count"): "bigquery.googleapis.com/job/num_in_flight",
    ("processing", "bq_scanned_bytes"): "bigquery.googleapis.com/query/scanned_bytes",
    ("tokens", "prediction_count"): "aiplatform.googleapis.com/publisher/online_serving/token_count",
    ("tokens", "error_count"): "aiplatform.googleapis.com/publisher/online_serving/error_count",
    ("tokens", "latency"): "aiplatform.googleapis.com/prediction/online/prediction_latencies",
    ("sla", "pubsub_undelivered"): "pubsub.googleapis.com/subscription/num_undelivered_messages",
    ("sla", "pubsub_oldest_age"): "pubsub.googleapis.com/subscription/oldest_unacked_message_age",
}

_WINDOW_TO_ALIGNER: Dict[int, str] = {
    3_600: "ALIGN_MEAN",
    86_400: "ALIGN_MEAN",
    604_800: "ALIGN_MEAN",
}


def _period_to_seconds(period: Union[TimePeriod, str]) -> int:
    """Convert period string ('1h', '24h', '7d', '30d') to total seconds."""
    raw = period.value if isinstance(period, TimePeriod) else str(period).strip().lower()
    if raw.endswith("h"):
        return int(raw[:-1]) * 3600
    if raw.endswith("d"):
        return int(raw[:-1]) * 86400
    if raw.endswith("m"):
        return int(raw[:-1]) * 60
    if raw.isdigit():
        return int(raw)
    return 86400


def calculate_bucket_seconds(
    period_seconds: int,
    bucket_override: Optional[Union[str, int]] = None,
    is_daily_snapshot: bool = False,
) -> int:
    """Compute standardized bucket seconds targeting 60-120 points per series.

    Allows overriding via bucket parameter ('1m', '5m', '15m', '1h', '6h' or integer seconds).
    Daily snapshot metrics (GCS) are always aligned to at least 86400 seconds.
    """
    if is_daily_snapshot:
        return 86400

    if bucket_override:
        if isinstance(bucket_override, int) and bucket_override > 0:
            return bucket_override
        s = str(bucket_override).strip().lower()
        if s != "auto" and s != "":
            if s.endswith("m"):
                return max(10, int(s[:-1]) * 60)
            if s.endswith("h"):
                return max(60, int(s[:-1]) * 3600)
            if s.endswith("s"):
                return max(10, int(s[:-1]))
            if s.isdigit():
                return max(10, int(s))

    # Dynamic target of 60-120 points
    if period_seconds <= 3600:  # 1h -> 60s (60 pts)
        return 60
    elif period_seconds <= 86400:  # 24h -> 900s (15m = 96 pts)
        return 900
    elif period_seconds <= 604800:  # 7d -> 7200s (2h = 84 pts)
        return 7200
    else:  # 30d -> 21600s (6h = 120 pts)
        return 21600


# ---------------------------------------------------------------------------
# Internal Circuit Breaker for GCP API calls
# ---------------------------------------------------------------------------


@dataclass
class _GCPCircuitBreaker:
    """Dedicated circuit breaker for GCP API quota / network failures."""

    failure_threshold: int = 5
    open_window: float = 60.0

    _state: _CircuitState = field(default=_CircuitState.CLOSED, init=False)
    _failure_count: int = field(default=0, init=False)
    _last_opened_at: float = field(default=0.0, init=False)
    _lock: asyncio.Lock = field(default_factory=asyncio.Lock, init=False)

    @property
    def state(self) -> _CircuitState:
        return self._state

    @staticmethod
    def _discard_awaitable(awaitable: Any) -> None:
        if isinstance(awaitable, asyncio.Future):
            awaitable.add_done_callback(
                lambda fut: None if fut.cancelled() else fut.exception()
            )
            awaitable.cancel()
        elif hasattr(awaitable, "close"):
            awaitable.close()

    async def call(self, coro: Coroutine) -> Any:
        async with self._lock:
            if self._state is _CircuitState.OPEN:
                elapsed = time.monotonic() - self._last_opened_at
                if elapsed < self.open_window:
                    self._discard_awaitable(coro)
                    raise GCPServiceError(
                        f"[GCPCircuitBreaker] GCP API circuit OPEN — "
                        f"retry in {self.open_window - elapsed:.0f}s"
                    )
                self._state = _CircuitState.HALF_OPEN
                logger.info("[GCPCircuitBreaker] Transitioning to HALF_OPEN (probe).")

        try:
            result = await coro
        except NotFound:
            return []
        except ResourceExhausted as exc:
            await self._open(exc)
            raise GCPQuotaExceededError(
                f"GCP Monitoring quota exhausted: {exc}"
            ) from exc
        except (GoogleAPICallError, ServiceUnavailable) as exc:
            await self._record_failure(exc)
            raise GCPServiceError(f"GCP API error: {exc}") from exc
        except Exception as exc:
            await self._record_failure(exc)
            raise
        else:
            await self._reset()
            return result

    async def _open(self, exc: Exception) -> None:
        async with self._lock:
            self._state = _CircuitState.OPEN
            self._last_opened_at = time.monotonic()
            logger.error("[GCPCircuitBreaker] Circuit OPENED (quota/error): %s", exc)

    async def _record_failure(self, exc: Exception) -> None:
        async with self._lock:
            self._failure_count += 1
            logger.warning("[GCPCircuitBreaker] Failure #%d: %s", self._failure_count, exc)
            if (
                self._state is _CircuitState.HALF_OPEN
                or self._failure_count >= self.failure_threshold
            ):
                self._state = _CircuitState.OPEN
                self._last_opened_at = time.monotonic()
                logger.error("[GCPCircuitBreaker] Circuit OPENED after repeated failures.")

    async def _reset(self) -> None:
        async with self._lock:
            if self._state is not _CircuitState.CLOSED:
                logger.info("[GCPCircuitBreaker] Circuit CLOSED (recovered).")
            self._state = _CircuitState.CLOSED
            self._failure_count = 0


# ---------------------------------------------------------------------------
# Data Structures
# ---------------------------------------------------------------------------


@dataclass
class MetricPoint:
    """A single time-series data point."""

    timestamp: datetime
    value: float
    labels: Dict[str, str] = field(default_factory=dict)
    sample_count: int | None = None


@dataclass
class MetricSeries:
    """Aggregated time-series result for a single GCP metric query."""

    metric_type: str
    category: str
    metric_name: str
    unit: str
    points: List[MetricPoint]
    aggregated_avg: float = 0.0
    aggregated_max: float = 0.0
    aggregated_min: float = 0.0
    fetched_at: datetime = field(default_factory=lambda: datetime.now(timezone.utc))
    resource_name: Optional[str] = None
    labels: Dict[str, str] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "metric_type": self.metric_type,
            "category": self.category,
            "metric_name": self.metric_name,
            "unit": self.unit,
            "resource_name": self.resource_name,
            "labels": self.labels,
            "aggregated_avg": round(self.aggregated_avg, 4),
            "aggregated_max": round(self.aggregated_max, 4),
            "aggregated_min": round(self.aggregated_min, 4),
            "fetched_at": self.fetched_at.isoformat(),
            "points": [
                {
                    "timestamp": p.timestamp.isoformat(),
                    "value": round(p.value, 6),
                    "labels": p.labels,
                    "sample_count": p.sample_count,
                }
                for p in self.points
            ],
        }


@dataclass
class LogBasedMetricResult:
    """Result from a Cloud Logging query."""

    query_type: str
    log_entries: List[Dict[str, Any]]
    total_count: int
    capped: bool = False
    estimated: bool = False
    error: Optional[str] = None
    fetched_at: datetime = field(default_factory=lambda: datetime.now(timezone.utc))

    def to_dict(self) -> Dict[str, Any]:
        return {
            "query_type": self.query_type,
            "total_count": self.total_count,
            "capped": self.capped,
            "estimated": self.estimated,
            "error": self.error,
            "fetched_at": self.fetched_at.isoformat(),
            "entries": self.log_entries,
        }


# ---------------------------------------------------------------------------
# Concurrency & Deduplication Helper
# ---------------------------------------------------------------------------


class InFlightDeduplicator:
    """Deduplicates simultaneous identical in-flight query requests."""

    def __init__(self) -> None:
        self._tasks: Dict[str, asyncio.Task] = {}
        self._lock = asyncio.Lock()

    async def execute(self, key: str, coro_fn: Callable[[], Coroutine]) -> Any:
        async with self._lock:
            if key in self._tasks and not self._tasks[key].done():
                task = self._tasks[key]
            else:
                task = asyncio.create_task(coro_fn())
                self._tasks[key] = task

        try:
            return await task
        finally:
            async with self._lock:
                if key in self._tasks and self._tasks[key].done():
                    self._tasks.pop(key, None)


# ---------------------------------------------------------------------------
# Low-level GCP Monitoring Service
# ---------------------------------------------------------------------------


class GCPMonitoringService:
    """Low-level interface to Cloud Monitoring API v3."""

    def __init__(
        self,
        project_id: str,
        credentials: Optional[Any] = None,
        circuit_failure_threshold: int = 5,
        circuit_open_window: float = 60.0,
        max_concurrency: int = 8,
    ) -> None:
        self.project_id = project_id
        self._project_name = f"projects/{project_id}"
        self._credentials = credentials
        self._breaker = _GCPCircuitBreaker(
            failure_threshold=circuit_failure_threshold,
            open_window=circuit_open_window,
        )
        self._monitoring_client: Optional[MetricServiceClient] = None
        self._uptime_client = None
        self._semaphore = asyncio.Semaphore(max_concurrency)
        self._log_service = GCPLogService(project_id=project_id, credentials=credentials)

    def _get_monitoring_client(self) -> MetricServiceClient:
        if not _MONITORING_AVAILABLE:
            raise GCPServiceError(
                "google-cloud-monitoring is not installed. "
                "Run: pip install google-cloud-monitoring"
            )
        if self._monitoring_client is None:
            kwargs: Dict[str, Any] = {}
            if self._credentials:
                kwargs["credentials"] = self._credentials
            self._monitoring_client = MetricServiceClient(**kwargs)
        return self._monitoring_client

    async def read_observability(self, kind, start, end, filters, check_map):
        from services.gcp_observability import read_checks, read_traffic

        def read():
            client = self._get_monitoring_client()
            interval = self._build_interval(start, end)
            if kind == "uptime":
                if self._uptime_client is None:
                    kwargs = {"credentials": self._credentials} if self._credentials else {}
                    self._uptime_client = monitoring_v3.UptimeCheckServiceClient(**kwargs)
                return read_checks(client, self._uptime_client, self.project_id, interval, filters, check_map)
            return read_traffic(client, self.project_id, interval, filters, history=kind == "history")

        async with self._semaphore:
            return await asyncio.to_thread(read)

    @staticmethod
    def _build_interval(
        start_time: datetime,
        end_time: datetime,
    ) -> TimeInterval:
        end_ts = Timestamp()
        end_ts.FromDatetime(end_time)
        start_ts = Timestamp()
        start_ts.FromDatetime(start_time)

        interval = TimeInterval()
        interval.end_time = end_ts
        interval.start_time = start_ts
        return interval

    async def list_descriptors(self, active_only: bool, page_token: str = "") -> dict:
        def read():
            descriptors = self._get_monitoring_client().list_metric_descriptors(
                request={"name": self._project_name, "active_only": active_only,
                         "filter": f'project={json.dumps(self.project_id)}',
                         "page_size": 100, "page_token": page_token},
                retry=None, timeout=15,
            )
            page = next(iter(descriptors.pages))
            return {"metrics": [{"type": d.type, "unit": d.unit, "name": d.display_name}
                                for d in page.metric_descriptors],
                    "next_page_token": page.next_page_token}

        async with self._semaphore:
            return await asyncio.to_thread(read)

    async def raw_series_page(self, metric_type: str, period: str, end: datetime,
                              page_token: str, environment_label: str, env: str,
                              start_time: Optional[datetime] = None) -> dict:
        filters = [f'metric.type={json.dumps(metric_type)}', f'project={json.dumps(self.project_id)}']
        if environment_label:
            filters.append(f'resource.labels.{environment_label}={json.dumps(env)}')
        start = start_time if start_time is not None else end - timedelta(seconds=_period_to_seconds(period))

        def read():
            pager = self._get_monitoring_client().list_time_series(
                request={
                    "name": self._project_name, "filter": " AND ".join(filters),
                    "interval": self._build_interval(start, end), "view": "FULL",
                    "page_size": 100, "page_token": page_token,
                }, retry=None, timeout=15,
            )
            page = next(iter(pager.pages))
            return {
                "series": [type(series).to_dict(series, always_print_fields_with_no_presence=False)
                           for series in page.time_series],
                "next_page_token": page.next_page_token,
                "end": end.isoformat(),
                "start": start.isoformat(),
                "project": self.project_id,
                "warnings": [error.message for error in page.execution_errors],
            }

        async with self._semaphore:
            return await asyncio.to_thread(read)

    async def query_metric(
        self,
        metric_type: str,
        period: str = "1h",
        aligner: str = "ALIGN_MEAN",
        reducer: str = "REDUCE_MEAN",
        alignment_period_seconds: int = 60,
        extra_filter: str = "",
        resource_labels: Optional[Dict[str, str]] = None,
        group_by_fields: Optional[Sequence[str]] = None,
        start_time: Optional[datetime] = None,
        end_time: Optional[datetime] = None,
        value_transform: Optional[Callable[[float], float]] = None,
    ) -> List[MetricSeries]:
        """Query Cloud Monitoring with role roles/monitoring.viewer.

        Uses asyncio.Semaphore for concurrency rate limiting and implements
        exponential backoff on 429 ResourceExhausted.
        """
        now = datetime.now(timezone.utc)
        if end_time is None:
            end_time = now
        if start_time is None:
            sec = _period_to_seconds(period)
            start_time = end_time - timedelta(seconds=sec)

        interval = self._build_interval(start_time, end_time)

        filters = [f'metric.type="{metric_type}"', f'project={json.dumps(self.project_id)}']
        if resource_labels:
            for k, v in resource_labels.items():
                safe_value = v.replace("\\", "\\\\").replace('"', '\\"')
                filters.append(f'resource.labels.{k}="{safe_value}"')
        if extra_filter:
            filters.append(extra_filter)

        filter_str = " AND ".join(filters)

        def _sync_query() -> List[MetricSeries]:
            client = self._get_monitoring_client()
            agg = Aggregation()
            agg.alignment_period = timedelta(seconds=alignment_period_seconds)

            aligner_enum = getattr(
                Aggregation.Aligner, aligner, Aggregation.Aligner.ALIGN_MEAN
            )
            agg.per_series_aligner = aligner_enum

            if reducer:
                reducer_enum = getattr(
                    Aggregation.Reducer, reducer, Aggregation.Reducer.REDUCE_MEAN
                )
                agg.cross_series_reducer = reducer_enum

            if group_by_fields:
                agg.group_by_fields.extend(list(group_by_fields))

            request = ListTimeSeriesRequest(
                name=self._project_name,
                filter=filter_str,
                interval=interval,
                aggregation=agg,
                view=monitoring_v3.ListTimeSeriesRequest.TimeSeriesView.FULL,
            )

            # Exponential backoff retry loop for 429
            max_retries = 3
            backoff_base = 0.5

            def complete_series():
                for page in client.list_time_series(request=request).pages:
                    if page.execution_errors:
                        raise GCPServiceError("Cloud Monitoring returned partial time series")
                    yield from page.time_series

            for attempt in range(max_retries):
                series_results: List[MetricSeries] = []
                try:
                    for ts in complete_series():
                        points: List[MetricPoint] = []
                        raw_values: List[float] = []

                        labels = dict(ts.metric.labels)
                        labels.update(dict(ts.resource.labels))

                        for point in ts.points:
                            end_time = point.interval.end_time
                            if hasattr(end_time, "todatetime"):
                                dt = end_time.todatetime(tzinfo=timezone.utc)
                            elif hasattr(end_time, "ToDatetime"):
                                dt = end_time.ToDatetime().replace(tzinfo=timezone.utc)
                            elif isinstance(end_time, datetime):
                                dt = end_time if end_time.tzinfo else end_time.replace(tzinfo=timezone.utc)
                            elif hasattr(end_time, "timestamp"):
                                dt = datetime.fromtimestamp(end_time.timestamp(), tz=timezone.utc)
                            else:
                                dt = datetime.fromtimestamp(
                                    end_time.seconds + getattr(end_time, "nanos", 0) / 1e9,
                                    tz=timezone.utc,
                                )

                            val_type = getattr(ts.value_type, "name", None)
                            if not val_type and isinstance(ts.value_type, int):
                                try:
                                    from google.api.metric_pb2 import MetricDescriptor as _MD
                                    val_type = _MD.ValueType.Name(ts.value_type)
                                except Exception:
                                    val_type = ""

                            sample_count = None
                            if val_type == "INT64":
                                val = float(point.value.int64_value)
                            elif val_type == "BOOL":
                                val = float(point.value.bool_value)
                            elif val_type == "DISTRIBUTION":
                                dist = point.value.distribution_value
                                if dist.count == 0:
                                    continue
                                sample_count = dist.count
                                if aligner == "ALIGN_PERCENTILE_95" and dist.bucket_counts and dist.bucket_options:
                                    # P95 percentile estimation from distribution buckets
                                    total_count = dist.count
                                    if total_count > 0:
                                        target_rank = 0.95 * total_count
                                        running_count = 0
                                        est_val = dist.mean
                                        bounds = getattr(dist.bucket_options.explicit_buckets, "bounds", [])
                                        for idx, b_count in enumerate(dist.bucket_counts):
                                            running_count += b_count
                                            if running_count >= target_rank:
                                                if bounds and idx < len(bounds):
                                                    est_val = bounds[idx]
                                                break
                                        val = float(est_val)
                                    else:
                                        val = float(dist.mean)
                                else:
                                    val = float(dist.mean)
                            else:
                                val = float(point.value.double_value)

                            if value_transform:
                                val = value_transform(val)

                            raw_values.append(val)
                            points.append(MetricPoint(timestamp=dt, value=val, labels=labels, sample_count=sample_count))

                        # Extract target resource name
                        res_name = (
                            labels.get("database_id")
                            or labels.get("instance_name")
                            or labels.get("instance_id")
                            or labels.get("bucket_name")
                            or labels.get("table_id")
                            or labels.get("model_id")
                        )

                        series = MetricSeries(
                            metric_type=metric_type,
                            category="",
                            metric_name="",
                            unit=ts.unit or "",
                            points=sorted(points, key=lambda p: p.timestamp),
                            resource_name=res_name,
                            labels=labels,
                        )
                        if raw_values:
                            series.aggregated_avg = sum(raw_values) / len(raw_values)
                            series.aggregated_max = max(raw_values)
                            series.aggregated_min = min(raw_values)
                        series_results.append(series)
                    break
                except NotFound:
                    logger.info("[GCPMonitoring] Metric %s not found in project (404), returning empty series", metric_type)
                    return []
                except ResourceExhausted as exc:
                    if attempt == max_retries - 1:
                        raise
                    sleep_dur = backoff_base * (2**attempt) + random.uniform(0.1, 0.4)
                    logger.warning("[GCPMonitoring] 429 Quota exhausted, backing off %.2fs", sleep_dur)
                    time.sleep(sleep_dur)

            return series_results

        async with self._semaphore:
            loop = asyncio.get_running_loop()
            return await self._breaker.call(
                loop.run_in_executor(None, _sync_query)
            )

    @property
    def circuit_state(self) -> _CircuitState:
        return self._breaker.state

    async def get_token_usage_logs(self, hours: int = 24, **kwargs: Any) -> LogBasedMetricResult:
        res = await self._log_service.get_token_usage_logs(hours=hours, **kwargs)
        return LogBasedMetricResult(
            query_type=res.query_type,
            log_entries=res.entries,
            total_count=res.total_count,
            capped=res.capped,
            estimated=res.estimated,
            error=res.error,
            fetched_at=res.fetched_at,
        )

    async def get_slow_query_logs(self, hours: int = 24, **kwargs: Any) -> LogBasedMetricResult:
        res = await self._log_service.get_slow_query_logs(hours=hours, **kwargs)
        return LogBasedMetricResult(
            query_type=res.query_type,
            log_entries=res.entries,
            total_count=res.total_count,
            capped=res.capped,
            estimated=res.estimated,
            error=res.error,
            fetched_at=res.fetched_at,
        )

    async def get_error_logs(self, hours: int = 24, **kwargs: Any) -> LogBasedMetricResult:
        res = await self._log_service.get_error_logs(hours=hours, **kwargs)
        return LogBasedMetricResult(
            query_type=res.query_type,
            log_entries=res.entries,
            total_count=res.total_count,
            capped=res.capped,
            estimated=res.estimated,
            error=res.error,
            fetched_at=res.fetched_at,
        )

    # ------------------------------------------------------------------
    # Category convenience queries (Preserved for existing router / test contracts)
    # ------------------------------------------------------------------

    async def get_compute_metrics(self, period: str = "1h", instance_id: Optional[str] = None) -> Dict[str, Any]:
        resource_labels = {"instance_id": instance_id} if instance_id else None
        metric_names = ["cpu_utilization", "uptime", "disk_read_bytes", "disk_write_bytes", "network_in", "network_out"]
        series_map: Dict[str, List[Dict[str, Any]]] = {}
        errors: List[str] = []

        transforms = {
            "cpu_utilization": lambda v: round(v * 100.0, 2) if v <= 1.0 else round(v, 2),
        }

        for name in metric_names:
            metric_type = METRIC_DESCRIPTORS.get(("cloud", name))
            if not metric_type:
                continue
            try:
                series_list = await self.query_metric(
                    metric_type=metric_type,
                    period=period,
                    resource_labels=resource_labels,
                    value_transform=transforms.get(name),
                )
                for s in series_list:
                    s.category = "cloud"
                    s.metric_name = name
                series_map[name] = [s.to_dict() for s in series_list]
            except Exception as exc:
                errors.append(str(exc))

        return {"category": "cloud", "period": period, "metrics": series_map, "errors": errors}

    async def get_cloudsql_metrics(self, period: str = "1h", database_id: Optional[str] = None) -> Dict[str, Any]:
        resource_labels = {"database_id": database_id} if database_id else None
        metric_names = ["queries", "connections", "cpu_utilization", "memory_utilization", "disk_utilization", "replication_lag"]
        series_map: Dict[str, List[Dict[str, Any]]] = {}
        errors: List[str] = []

        for name in metric_names:
            metric_type = METRIC_DESCRIPTORS.get(("database", name))
            if not metric_type:
                continue
            try:
                series_list = await self.query_metric(metric_type=metric_type, period=period, resource_labels=resource_labels)
                for s in series_list:
                    s.category = "database"
                    s.metric_name = name
                series_map[name] = [s.to_dict() for s in series_list]
            except Exception as exc:
                errors.append(str(exc))

        return {"category": "database", "period": period, "metrics": series_map, "errors": errors}

    async def get_storage_metrics(self, period: str = "1h", bucket_name: Optional[str] = None) -> Dict[str, Any]:
        resource_labels = {"bucket_name": bucket_name} if bucket_name else None
        metric_names = ["total_bytes", "bucket_bytes", "request_count", "received_bytes", "sent_bytes"]
        series_map: Dict[str, List[Dict[str, Any]]] = {}
        errors: List[str] = []

        for name in metric_names:
            metric_type = METRIC_DESCRIPTORS.get(("storage", name))
            if not metric_type:
                continue
            try:
                daily = name in {"total_bytes", "bucket_bytes"}
                series_list = await self.query_metric(
                    metric_type=metric_type,
                    period=period if not daily or _period_to_seconds(period) >= 86400 else "24h",
                    alignment_period_seconds=86400 if daily else 60,
                    resource_labels=resource_labels,
                )
                for s in series_list:
                    s.category = "storage"
                    s.metric_name = name
                series_map[name] = [s.to_dict() for s in series_list]
            except Exception as exc:
                errors.append(str(exc))

        return {"category": "storage", "period": period, "metrics": series_map, "errors": errors}


# ---------------------------------------------------------------------------
# CachedGCPMetricsService — Cache-Aside Orchestrator
# ---------------------------------------------------------------------------


class CachedGCPMetricsService:
    """Primary Cache-Aside Orchestrator driven exclusively by real GCP data.

    Provides metric-level caching, parallel dual-window processing, dynamic alignment,
    environment scoping, and inventory extraction.
    """

    def __init__(
        self,
        project_id: str,
        cache: RedisCache,
        default_ttl: int = 60,
        gcp_circuit_failure_threshold: int = 5,
        gcp_circuit_open_window: float = 60.0,
        credentials: Optional[Any] = None,
        project_map: Optional[Dict[str, str]] = None,
    ) -> None:
        self.project_id = project_id
        self.cache = cache
        self.default_ttl = default_ttl
        self._credentials = credentials
        self._project_map = project_map or self._parse_project_map()
        self._dedup = InFlightDeduplicator()

        self._gcp = GCPMonitoringService(
            project_id=project_id,
            credentials=credentials,
            circuit_failure_threshold=gcp_circuit_failure_threshold,
            circuit_open_window=gcp_circuit_open_window,
        )
        self._project_clients: Dict[str, GCPMonitoringService] = {project_id: self._gcp}
        self._circuit_failure_threshold = gcp_circuit_failure_threshold
        self._circuit_open_window = gcp_circuit_open_window

    def _client_for_project(self, project_id: str) -> GCPMonitoringService:
        if project_id not in self._project_clients:
            self._project_clients[project_id] = GCPMonitoringService(
                project_id=project_id,
                credentials=self._credentials,
                circuit_failure_threshold=self._circuit_failure_threshold,
                circuit_open_window=self._circuit_open_window,
            )
        return self._project_clients[project_id]

    @staticmethod
    def _parse_project_map() -> Dict[str, str]:
        raw = os.getenv("GCP_PROJECT_MAP", "").strip()
        if not raw:
            return {}
        if raw.startswith("{"):
            try:
                return json.loads(raw)
            except Exception:
                pass
        mapping: Dict[str, str] = {}
        for part in raw.split(","):
            if ":" in part:
                k, v = part.split(":", 1)
                mapping[k.strip().upper()] = v.strip()
        return mapping

    def resolve_environment(self, env: Union[Environment, str]) -> Tuple[str, str, Optional[str]]:
        """Resolve target GCP project ID and scoping model for an environment tier.

        Returns: (target_project_id, environment_scope, warning_message_or_none)
        """
        env_str = env.value if isinstance(env, Environment) else str(env).upper()
        if env_str in self._project_map:
            return self._project_map[env_str], "project-mapped", None

        env_label = os.getenv("GCP_ENV_LABEL", "").strip()
        if env_label:
            return self.project_id, "label-filtered", None

        return (
            self.project_id,
            "single-project",
            f"Environment mapping not configured for {env_str}; displaying single-project scope.",
        )

    async def metric_catalog(self, env: Environment, active_only: bool, page_token: str = "") -> dict:
        project, scope, warning = self.resolve_environment(env)
        page = await self._client_for_project(project).list_descriptors(active_only, page_token)
        return {"project": project, "scope": scope, "warning": warning, **page}

    async def observability(self, env: Environment, period: TimePeriod, start=None, end=None):
        from schemas import GCPObservability, ObservationState
        from services.gcp_observability import collect

        project, scope, warning = self.resolve_environment(env)
        if period != TimePeriod.CUSTOM:
            # Cloud Run request counts can arrive up to two minutes after sampling.
            end = datetime.now(timezone.utc).replace(second=0, microsecond=0) - timedelta(minutes=2)
            start = end - timedelta(seconds=_period_to_seconds(period))
        filters = []
        if scope == "label-filtered":
            filters.append(f'resource.labels.{os.environ["GCP_ENV_LABEL"].strip()}={json.dumps(env.value)}')
        raw_map = os.getenv("GCP_UPTIME_CHECK_SERVICES", "{}") or "{}"
        key = self.build_metric_cache_key(project, "observability-v2", f"{start}/{end}", 60,
                                          repr((scope, env.value, filters, raw_map)))
        cached = await self.cache.get(key)
        if cached is not None:
            return GCPObservability.model_validate(cached).model_copy(update={"source": "cache"})

        async def fetch():
            monitoring = self._client_for_project(project)

            async def run(kind, first, last, conditions):
                check_map = {}
                if kind == "uptime":
                    for name, target in json.loads(raw_map).items():
                        region, service = target.split("/", 1)
                        if not region or not service:
                            raise ValueError("GCP_UPTIME_CHECK_SERVICES requires region/service")
                        check_map[name] = (region, service)
                return await monitoring.read_observability(kind, first, last, conditions, check_map)

            result = await collect(run, start, end, scope, warning, filters)
            states = [result.total.traffic.state, result.total.availability.state,
                      result.total.growth[0].state]
            if ObservationState.UNAVAILABLE not in states:
                await self.cache.set(key, result.model_dump(mode="json"), ttl=self.default_ttl)
            return result

        return await self._dedup.execute(key, fetch)

    async def catalog_series(self, env: Environment, metric_type: str, period: TimePeriod,
                             end: datetime, page_token: str, start_time: Optional[datetime] = None) -> dict:
        project, scope, warning = self.resolve_environment(env)
        label = os.getenv("GCP_ENV_LABEL", "").strip() if scope == "label-filtered" else ""
        page = await self._client_for_project(project).raw_series_page(
            metric_type, period.value, end, page_token, label, env.value, start_time,
        )
        return {**page, "scope": scope, "warning": warning}

    # ------------------------------------------------------------------
    # Metric-Level Caching Key Builder
    # ------------------------------------------------------------------

    @staticmethod
    def build_metric_cache_key(
        project: str,
        metric_type: str,
        period: str,
        bucket_seconds: int,
        filter_str: str = "",
    ) -> str:
        """Pattern: gcp:{project}:{metric_type}:{period}:{bucket}:{filter_hash}"""
        f_hash = hashlib.md5(filter_str.encode("utf-8")).hexdigest()[:8] if filter_str else "all"
        return f"gcp:{project}:{metric_type}:{period}:{bucket_seconds}:{f_hash}"

    # ------------------------------------------------------------------
    # Core Reading Fetcher: Dual-Window Parallel Ingestion
    # ------------------------------------------------------------------

    async def get_reading_for_definition(
        self,
        defn: MetricDefinition,
        filters: DashboardFilterParams,
        target_project: str,
        effective_env: Environment,
    ) -> MetricReading:
        """Fetch a single MetricReading for a MetricDefinition using real GCP data only.

        Executes current and baseline comparison windows in parallel to calculate change_percentage.
        """
        services = {"cloud": "Compute Engine", "database": "Cloud SQL", "storage": "Cloud Storage",
                    "processing": "BigQuery", "tokens": "Vertex AI"}
        if filters.service and filters.service not in {"All services", "Todos os serviços", services.get(defn.category)}:
            return MetricReading(current_value=0, unit=defn.unit, status=MetricStatus.HEALTHY,
                                 available=False, source="unavailable", reason="Fora do serviço selecionado")
        # Guard 1: Requires GCP Billing
        if defn.requires_billing:
            return MetricReading(
                current_value=0.0,
                unit=defn.unit,
                status=MetricStatus.HEALTHY,
                available=False,
                source="unavailable",
                reason=defn.unavailable_reason or "Billing source is not configured; cost integration is not implemented",
                bucket_seconds=0,
                gcp_metric_types=defn.gcp_metric_types,
                timestamps=[],
                resources=[],
            )

        # Guard 2: No metric types defined
        if not defn.gcp_metric_types:
            return MetricReading(
                current_value=0.0,
                unit=defn.unit,
                status=MetricStatus.HEALTHY,
                available=False,
                source="unavailable",
                reason=defn.unavailable_reason or "No metric source configured",
                bucket_seconds=0,
                gcp_metric_types=[],
                timestamps=[],
                resources=[],
            )

        if filters.time_period == TimePeriod.CUSTOM:
            period_seconds = max(1, int((filters.end_time - filters.start_time).total_seconds()))
        else:
            period_seconds = defn.window_seconds or _period_to_seconds(filters.time_period)
            if defn.is_daily_snapshot:
                period_seconds = max(period_seconds, 86400)
        bucket_sec = calculate_bucket_seconds(
            period_seconds=period_seconds,
            bucket_override=filters.bucket,
            is_daily_snapshot=defn.is_daily_snapshot,
        )

        # Build extra filters
        extra_filters = []
        if defn.filter_template:
            extra_filters.append(defn.filter_template)
        env_label = os.getenv("GCP_ENV_LABEL", "").strip()
        if env_label and target_project == self.project_id and effective_env.value not in self._project_map:
            extra_filters.append(f'resource.labels.{env_label}="{effective_env.value}"')
        if filters.resource_id:
            resource_label = defn.resource_filter_label or {
                "cloud": "instance_id",
                "database": "database_id",
                "storage": "bucket_name",
            }.get(defn.category)
            if resource_label:
                safe_id = filters.resource_id.replace("\\", "\\\\").replace('"', '\\"')
                extra_filters.append(f'resource.labels.{resource_label}="{safe_id}"')

        combined_filter = " AND ".join(extra_filters)

        # Attempt metric types in candidate order
        series_list: List[MetricSeries] = []
        baseline_series_list: List[MetricSeries] = []
        active_metric_type: Optional[str] = None
        collection_failed = False
        observation_window = {}
        from_cache = False

        for candidate_type in defn.gcp_metric_types:
            aligner = defn.candidate_aligners.get(candidate_type, defn.aligner)
            cache_key = self.build_metric_cache_key(
                project=target_project,
                metric_type=candidate_type,
                period=f"{filters.start_time}/{filters.end_time}" if filters.time_period == TimePeriod.CUSTOM else str(period_seconds),
                bucket_seconds=bucket_sec,
                filter_str=f"v2|{combined_filter}|{aligner}|{defn.reducer}|{defn.group_by_fields}|{defn.id}|{effective_env.value if env_label else ''}",
            )

            # TTL: max(default_ttl, bucket_seconds), daily metrics >= 300s
            ttl = max(self.default_ttl, bucket_sec)
            if defn.is_daily_snapshot:
                ttl = max(ttl, 300)

            async def _fetch_dual():
                cur_end = filters.end_time if filters.time_period == TimePeriod.CUSTOM else datetime.now(timezone.utc)
                cur_start = filters.start_time if filters.time_period == TimePeriod.CUSTOM else cur_end - timedelta(seconds=period_seconds)
                prev_end = cur_start
                prev_start = prev_end - (cur_end - cur_start)
                monitoring = self._client_for_project(target_project)
                cur_task = monitoring.query_metric(
                    metric_type=candidate_type,
                    period=filters.time_period.value,
                    aligner=aligner,
                    reducer=defn.reducer,
                    alignment_period_seconds=bucket_sec,
                    extra_filter=combined_filter,
                    group_by_fields=defn.group_by_fields,
                    start_time=cur_start,
                    end_time=cur_end,
                    value_transform=defn.value_transform,
                )
                prev_task = monitoring.query_metric(
                    metric_type=candidate_type,
                    period=filters.time_period.value,
                    aligner=aligner,
                    reducer=defn.reducer,
                    alignment_period_seconds=bucket_sec,
                    extra_filter=combined_filter,
                    group_by_fields=defn.group_by_fields,
                    start_time=prev_start,
                    end_time=prev_end,
                    value_transform=defn.value_transform,
                )
                cur_res, prev_res = await asyncio.gather(cur_task, prev_task)
                return cur_res, prev_res, {
                    "window_start": cur_start.isoformat(),
                    "window_end": cur_end.isoformat(),
                    "collected_at": datetime.now(timezone.utc).isoformat(),
                }

            try:
                # Deduplicate and check cache
                async def _cached_call():
                    c_list, p_list, window = await _fetch_dual()
                    return [s.to_dict() for s in c_list], [s.to_dict() for s in p_list], window

                cached_raw, hit = await self.cache.get_or_fetch_with_meta(
                    key=cache_key,
                    fetcher=lambda: self._dedup.execute(cache_key, _cached_call),
                    ttl=ttl, register_prewarm=False,
                )
                from_cache = hit

                if cached_raw and isinstance(cached_raw, (list, tuple)) and len(cached_raw) == 3:
                    cur_dicts, prev_dicts, observation_window = cached_raw
                    if cur_dicts and any(item.get("points") for item in cur_dicts):
                        active_metric_type = candidate_type
                        # Reconstruct MetricSeries
                        for d in cur_dicts:
                            pts = [
                                MetricPoint(
                                    timestamp=datetime.fromisoformat(p["timestamp"]),
                                    value=float(p["value"]),
                                    labels=p.get("labels", {}),
                                    sample_count=p.get("sample_count"),
                                )
                                for p in d.get("points", [])
                            ]
                            s = MetricSeries(
                                metric_type=d["metric_type"],
                                category=defn.category,
                                metric_name=defn.field_name,
                                unit=d.get("unit", defn.unit),
                                points=pts,
                                aggregated_avg=d.get("aggregated_avg", 0.0),
                                aggregated_max=d.get("aggregated_max", 0.0),
                                aggregated_min=d.get("aggregated_min", 0.0),
                                resource_name=d.get("resource_name"),
                                labels=d.get("labels", {}),
                            )
                            series_list.append(s)

                        for d in prev_dicts:
                            pts = [
                                MetricPoint(
                                    timestamp=datetime.fromisoformat(p["timestamp"]),
                                    value=float(p["value"]),
                                    labels=p.get("labels", {}),
                                    sample_count=p.get("sample_count"),
                                )
                                for p in d.get("points", [])
                            ]
                            s = MetricSeries(
                                metric_type=d["metric_type"],
                                category=defn.category,
                                metric_name=defn.field_name,
                                unit=d.get("unit", defn.unit),
                                points=pts,
                                aggregated_avg=d.get("aggregated_avg", 0.0),
                            )
                            baseline_series_list.append(s)
                        break
            except Exception as exc:
                collection_failed = True
                logger.warning(
                    "[GCPService] Candidate %s query failed for %s: %s",
                    candidate_type, defn.id, exc
                )

        # If Ops Agent is required and no data returned
        if defn.requires_ops_agent and not series_list:
            return MetricReading(
                current_value=0.0,
                unit=defn.unit,
                status=MetricStatus.HEALTHY,
                available=False,
                source="unavailable",
                reason="Falha na coleta no Cloud Monitoring." if collection_failed else (
                    defn.unavailable_reason or "Requires Google Cloud Ops Agent installed on VMs"
                ),
                metadata={**observation_window, "collection_failed": collection_failed},
                bucket_seconds=bucket_sec,
                gcp_metric_types=defn.gcp_metric_types,
                timestamps=[],
                resources=[],
            )

        if not series_list:
            return MetricReading(
                current_value=0.0,
                unit=defn.unit,
                status=MetricStatus.HEALTHY,
                available=False,
                source="unavailable",
                reason="Falha na coleta no Cloud Monitoring." if collection_failed else (
                    defn.unavailable_reason or "Sem amostras no período selecionado."
                ),
                metadata={**observation_window, "collection_failed": collection_failed},
                bucket_seconds=bucket_sec,
                gcp_metric_types=defn.gcp_metric_types,
                timestamps=[],
                resources=[],
            )

        if defn.id == API_SUCCESS_DEFINITION.id:
            from services.gcp_observability import http_response_class

            counts = [
                (http_response_class(series.labels.get("response_code_class", "")), sum(point.value for point in series.points))
                for series in series_list
            ]
            total = sum(count for _, count in counts)
            successful = sum(count for response_class, count in counts if response_class == "2xx")
            classified = all(response_class or not count for response_class, count in counts)
            return MetricReading(
                current_value=100.0 * successful / total if total > 0 and classified else 0.0,
                unit="%",
                status=MetricStatus.HEALTHY,
                available=total > 0 and classified,
                source=("cache" if from_cache else "gcp") if total > 0 and classified else "unavailable",
                reason=("Há respostas de API sem classificação HTTP." if not classified else
                        None if total > 0 else "Nenhuma resposta de API contabilizada no período."),
                metadata={**observation_window, "observed_responses": total},
                timestamps=sorted({point.timestamp.isoformat() for series in series_list for point in series.points}),
                gcp_metric_types=defn.gcp_metric_types,
            )

        for series in series_list:
            if series.labels:
                resource_inventory.record_series_labels(
                    category=defn.category, metric_type=series.metric_type,
                    labels=series.labels, env=effective_env, project=target_project,
                )

        def align_observations(series_group):
            buckets: dict[datetime, list[MetricPoint]] = {}
            for series in series_group:
                for point in series.points:
                    buckets.setdefault(point.timestamp, []).append(point)
            aligned = []
            for instant, points in sorted(buckets.items()):
                samples = None
                if defn.period_aggregation == "weighted_mean":
                    samples = sum(point.sample_count or 0 for point in points)
                    if not samples:
                        continue
                    value = sum(point.value * (point.sample_count or 0) for point in points) / samples
                elif defn.reducer == "REDUCE_SUM":
                    value = sum(point.value for point in points)
                elif defn.reducer == "REDUCE_MAX":
                    value = max(point.value for point in points)
                else:
                    value = sum(point.value for point in points) / len(points)
                aligned.append(MetricPoint(instant, value, sample_count=samples))
            return aligned

        def summarize(points, aggregation):
            if not points:
                return None
            if aggregation == "weighted_mean":
                samples = sum(point.sample_count or 0 for point in points)
                return sum(point.value * (point.sample_count or 0) for point in points) / samples if samples else None
            if aggregation == "sum":
                return sum(point.value for point in points)
            if aggregation == "max":
                return max(point.value for point in points)
            if aggregation == "mean":
                return sum(point.value for point in points) / len(points)
            return points[-1].value

        aggregation = defn.period_aggregation
        if defn.window_seconds:
            aggregation = "sum"
        elif defn.average_over_period:
            aggregation = "mean"
        current_points = align_observations(series_list)
        current_val = summarize(current_points, aggregation)
        if current_val is None:
            return MetricReading(current_value=0, unit=defn.unit, available=False, source="unavailable",
                                 reason="Sem amostras válidas para a agregação da métrica.",
                                 metadata=observation_window, gcp_metric_types=defn.gcp_metric_types)
        merged_points = [TimeSeriesPoint(timestamp=point.timestamp, value=round(point.value, 4))
                         for point in current_points]
        sorted_ts = [point.timestamp.isoformat() for point in current_points]
        comparison = "mean" if aggregation == "latest" else aggregation
        comparison_value = summarize(current_points, comparison)
        prev_avg = summarize(align_observations(baseline_series_list), comparison)

        change_pct: Optional[float] = None
        trend: Optional[TrendDirection] = None
        if prev_avg is not None and abs(prev_avg) > 1e-6:
            change_pct = round(((comparison_value - prev_avg) / abs(prev_avg)) * 100.0, 2)
            if change_pct > 1.0:
                trend = TrendDirection.UP
            elif change_pct < -1.0:
                trend = TrendDirection.DOWN
            else:
                trend = TrendDirection.FLAT

        # Build ResourceBreakdownItems
        resources: List[ResourceBreakdownItem] = []
        for s in series_list:
            r_name = (
                s.resource_name
                or (s.labels.get("name") if s.labels else None)
                or (s.labels.get("instance_id") if s.labels else None)
                or (s.labels.get("instance_name") if s.labels else None)
                or (s.labels.get("project_id") if s.labels else None)
                or "resource-1"
            )
            if not s.points:
                continue
            r_val = summarize(s.points, aggregation) if defn.period_aggregation != "latest" else s.aggregated_avg
            if r_val is None:
                continue
            r_region = s.labels.get("region") or s.labels.get("location") or s.labels.get("zone")
            resources.append(
                ResourceBreakdownItem(
                    name=r_name,
                    region=r_region,
                    value=round(r_val, 2),
                    labels=s.labels,
                    series=[round(p.value, 2) for p in s.points],
                    timestamps=[p.timestamp for p in s.points],
                )
            )

        reading = MetricReading(
            current_value=current_val if defn.id == "sla.availability_percent" else round(current_val, 4),
            unit=defn.unit,
            status=MetricStatus.HEALTHY,
            time_series=merged_points,
            change_percentage=change_pct,
            trend=trend,
            available=True,
            source="cache" if from_cache else "gcp",
            reason=None,
            bucket_seconds=bucket_sec,
            gcp_metric_types=[active_metric_type] if active_metric_type else defn.gcp_metric_types,
            timestamps=sorted_ts,
            metadata={**observation_window, "aggregation": aggregation, "observed_buckets": len(merged_points),
                      "sample_count": sum(point.sample_count or 0 for point in current_points)
                      if aggregation == "weighted_mean" else None},
            resources=resources,
        )
        return reading

    # ------------------------------------------------------------------
    # Category Builders
    # ------------------------------------------------------------------

    async def build_database_metrics(
        self,
        filters: DashboardFilterParams,
        target_project: str,
        effective_env: Environment,
    ) -> DatabaseMetrics:
        definitions = [
            ("qps", "database.qps"),
            ("active_connections", "database.active_connections"),
            ("locks", "database.locks"),
            ("slow_queries_count", "database.slow_queries_count"),
            ("avg_response_time_ms", "database.avg_response_time_ms"),
            ("cpu_io_percent", "database.cpu_io_percent"),
            ("replication_lag_seconds", "database.replication_lag_seconds"),
        ]
        tasks = [
            self.get_reading_for_definition(
                METRIC_DEFINITIONS[def_id], filters, target_project, effective_env
            )
            for _, def_id in definitions
        ]
        readings = await asyncio.gather(*tasks)
        reading_dict = dict(zip([name for name, _ in definitions], readings))

        # Check for slow queries via Cloud Logging if slow_queries_count is unavailable
        if (not reading_dict["slow_queries_count"].available and filters.time_period != TimePeriod.CUSTOM
                and filters.service in (None, "All services", "Todos os serviços", "Cloud SQL")):
            reading_dict["slow_queries_count"].metadata["provider"] = "Cloud Logging"
            try:
                hours = max(1, _period_to_seconds(filters.time_period) // 3600)
                sq_res = await self._client_for_project(target_project).get_slow_query_logs(
                    hours=hours,
                    threshold_ms=500,
                    database_id=filters.resource_id if filters.resource_id else None,
                )
                if sq_res.error is None:
                    reading_dict["slow_queries_count"] = MetricReading(
                        current_value=float(sq_res.total_count),
                        unit="count",
                        status=MetricStatus.HEALTHY,
                        available=True,
                        source="gcp",
                        reason="Contagem parcial: a busca atingiu o limite de registros." if sq_res.capped else None,
                        metadata={"provider": "Cloud Logging"},
                        bucket_seconds=3600,
                        gcp_metric_types=[],
                        timestamps=[],
                        resources=[],
                    )
                else:
                    reading_dict["slow_queries_count"].reason = "Falha na coleta no Cloud Logging."
                    reading_dict["slow_queries_count"].metadata["collection_failed"] = True
            except Exception:
                reading_dict["slow_queries_count"].reason = "Falha na coleta no Cloud Logging."
                reading_dict["slow_queries_count"].metadata["collection_failed"] = True

        return DatabaseMetrics(
            environment=effective_env,
            timestamp=datetime.now(timezone.utc),
            **reading_dict,
        )

    async def build_cloud_metrics(
        self,
        filters: DashboardFilterParams,
        target_project: str,
        effective_env: Environment,
    ) -> CloudMetrics:
        definitions = [
            ("cpu_percent", "cloud.cpu_percent"),
            ("memory_percent", "cloud.memory_percent"),
            ("disk_percent", "cloud.disk_percent"),
            ("estimated_cost_usd", "cloud.estimated_cost_usd"),
            ("uptime_percent", "cloud.uptime_percent"),
        ]
        tasks = [
            self.get_reading_for_definition(
                METRIC_DEFINITIONS[def_id], filters, target_project, effective_env
            )
            for _, def_id in definitions
        ]
        readings = await asyncio.gather(*tasks)
        reading_dict = dict(zip([name for name, _ in definitions], readings))

        return CloudMetrics(
            environment=effective_env,
            timestamp=datetime.now(timezone.utc),
            **reading_dict,
        )

    async def build_storage_metrics(
        self,
        filters: DashboardFilterParams,
        target_project: str,
        effective_env: Environment,
    ) -> StorageMetrics:
        definitions = [
            ("total_usage", "storage.total_usage"),
            ("bucket_volume_usage_percent", "storage.bucket_volume_usage_percent"),
            ("iops", "storage.iops"),
            ("read_write_throughput_mb_s", "storage.read_write_throughput_mb_s"),
            ("latency_ms", "storage.latency_ms"),
        ]
        tasks = [
            self.get_reading_for_definition(
                METRIC_DEFINITIONS[def_id], filters, target_project, effective_env
            )
            for _, def_id in definitions
        ]
        readings = await asyncio.gather(*tasks)
        reading_dict = dict(zip([name for name, _ in definitions], readings))

        return StorageMetrics(
            environment=effective_env,
            timestamp=datetime.now(timezone.utc),
            **reading_dict,
        )

    async def build_processing_metrics(
        self,
        filters: DashboardFilterParams,
        target_project: str,
        effective_env: Environment,
    ) -> ProcessingMetrics:
        definitions = [
            ("queued_jobs", "processing.queued_jobs"),
            ("running_jobs", "processing.running_jobs"),
            ("avg_processing_time_seconds", "processing.avg_processing_time_seconds"),
            ("failure_counts", "processing.failure_counts"),
        ]
        tasks = [
            self.get_reading_for_definition(
                METRIC_DEFINITIONS[def_id], filters, target_project, effective_env
            )
            for _, def_id in definitions
        ]
        readings = await asyncio.gather(*tasks)
        reading_dict = dict(zip([name for name, _ in definitions], readings))

        return ProcessingMetrics(
            environment=effective_env,
            timestamp=datetime.now(timezone.utc),
            **reading_dict,
        )

    async def build_token_metrics(
        self,
        filters: DashboardFilterParams,
        target_project: str,
        effective_env: Environment,
    ) -> TokenUsageMetrics:
        definitions = [
            ("daily_token_count", "tokens.daily_token_count"),
            ("weekly_token_count", "tokens.weekly_token_count"),
            ("cost_per_model", "tokens.cost_per_model"),
            ("error_rate_percent", "tokens.error_rate_percent"),
            ("rate_limit_breaches", "tokens.rate_limit_breaches"),
        ]
        tasks = [
            self.get_reading_for_definition(
                METRIC_DEFINITIONS[def_id], filters, target_project, effective_env
            )
            for _, def_id in definitions
        ]
        readings = await asyncio.gather(*tasks)
        reading_dict = dict(zip([name for name, _ in definitions], readings))

        return TokenUsageMetrics(
            environment=effective_env,
            timestamp=datetime.now(timezone.utc),
            **reading_dict,
        )

    async def build_sla_metrics(
        self,
        filters: DashboardFilterParams,
        target_project: str,
        effective_env: Environment,
    ) -> SlaMetrics:
        definitions = [
            ("availability_percent", "sla.availability_percent"),
            ("error_counts_4xx_5xx", "sla.error_counts_4xx_5xx"),
            ("peak_usage_percent", "sla.peak_usage_percent"),
            ("growth_trend_percent", "sla.growth_trend_percent"),
        ]
        tasks = [
            self.get_reading_for_definition(
                METRIC_DEFINITIONS[def_id], filters, target_project, effective_env
            )
            for _, def_id in definitions
        ]
        readings = await asyncio.gather(*tasks)
        reading_dict = dict(zip([name for name, _ in definitions], readings))

        api_success = None
        if not reading_dict["availability_percent"].available:
            api_success = await self.get_reading_for_definition(
                API_SUCCESS_DEFINITION, filters, target_project, effective_env
            )

        return SlaMetrics(
            environment=effective_env,
            timestamp=datetime.now(timezone.utc),
            api_success_percent=api_success,
            **reading_dict,
        )

    # ------------------------------------------------------------------
    # Local Alert Evaluation Engine
    # ------------------------------------------------------------------

    # ------------------------------------------------------------------
    # Root Overview Aggregator
    # ------------------------------------------------------------------

    async def get_overview_payload(self, filters: DashboardFilterParams) -> DashboardMetricsPayload:
        """Stream live aggregated GCP data for /api/v1/metrics/overview."""
        target_project, env_scope, warning = self.resolve_environment(filters.environment)
        warnings: List[str] = [warning] if warning else []

        # Concurrently build metric categories
        db_task = self.build_database_metrics(filters, target_project, filters.environment)
        cloud_task = self.build_cloud_metrics(filters, target_project, filters.environment)
        storage_task = self.build_storage_metrics(filters, target_project, filters.environment)
        proc_task = self.build_processing_metrics(filters, target_project, filters.environment)
        token_task = self.build_token_metrics(filters, target_project, filters.environment)

        db, cloud, storage, proc, tokens = await asyncio.gather(
            db_task, cloud_task, storage_task, proc_task, token_task
        )

        sla = await self.build_sla_metrics(filters, target_project, filters.environment)

        # Local threshold alert evaluation
        active_alerts = evaluate_local_alerts(db, cloud, storage, proc, tokens, sla)

        period_seconds = (max(1, int((filters.end_time - filters.start_time).total_seconds()))
                          if filters.time_period == TimePeriod.CUSTOM else _period_to_seconds(filters.time_period))
        bucket_sec = calculate_bucket_seconds(period_seconds, filters.bucket)

        # Overall data source provenance
        sources = {reading.source for section in (db, cloud, storage, proc, tokens, sla)
                   for _, reading in section if isinstance(reading, MetricReading) and reading.available}
        data_source = "cache" if "cache" in sources and "gcp" not in sources else ("gcp" if "gcp" in sources else "unavailable")

        payload = DashboardMetricsPayload(
            filter_params=filters,
            database=db,
            cloud=cloud,
            storage=storage,
            processing=proc,
            tokens=tokens,
            sla=sla,
            active_alerts=active_alerts,
            data_source=data_source,
            generated_at=datetime.now(timezone.utc),
            bucket_seconds=bucket_sec,
            environment_scope=env_scope,
            warnings=warnings,
        )
        return payload

    # ------------------------------------------------------------------
    # Diagnostics & Health Check (Acceptance Criterion 1)
    # ------------------------------------------------------------------

    async def health(self) -> Dict[str, Any]:
        """Comprehensive diagnostic health snapshot.

        Details:
          - Monitoring SDK state & probe
          - Logging SDK state & probe
          - Active project ID & project map
          - Missing IAM permissions (roles/monitoring.viewer, roles/logging.viewer)
          - Cache health & circuit breaker
        """
        missing_permissions: List[str] = []
        monitoring_state = "unreachable"
        logging_state = "unreachable"

        # 1. Probe Monitoring API
        if not _MONITORING_AVAILABLE:
            monitoring_state = "sdk_not_installed"
        else:
            try:
                client = self._gcp._get_monitoring_client()
                req = monitoring_v3.ListMetricDescriptorsRequest(
                    name=f"projects/{self.project_id}",
                    page_size=1,
                )
                loop = asyncio.get_running_loop()
                await loop.run_in_executor(
                    None,
                    lambda: next(iter(client.list_metric_descriptors(request=req, timeout=5)), None),
                )
                monitoring_state = "ok"
            except (PermissionDenied, Forbidden):
                monitoring_state = "unauthorized"
                missing_permissions.append("roles/monitoring.viewer")
            except Exception as exc:
                monitoring_state = f"degraded: {exc}"

        # 2. Probe Logging API
        if not _LOGGING_AVAILABLE:
            logging_state = "sdk_not_installed"
        else:
            try:
                log_client = self._gcp._log_service._get_client()
                loop = asyncio.get_running_loop()
                await loop.run_in_executor(
                    None,
                    lambda: next(
                        iter(
                            log_client.list_entries(
                                resource_names=[f"projects/{self.project_id}"],
                                max_results=1,
                                page_size=1,
                            )
                        ),
                        None,
                    ),
                )
                logging_state = "ok"
            except (PermissionDenied, Forbidden):
                logging_state = "unauthorized"
                missing_permissions.append("roles/logging.viewer")
            except Exception as exc:
                logging_state = f"degraded: {exc}"

        cache_health = await self.cache.health()

        return {
            "service": "CachedGCPMetricsService",
            "gcp": {
                "monitoring_sdk_available": _MONITORING_AVAILABLE,
                "logging_sdk_available": _LOGGING_AVAILABLE,
                "monitoring_state": monitoring_state,
                "logging_state": logging_state,
                "active_project_id": self.project_id,
                "project_map": self._project_map,
                "environment_scope": "project-mapped" if self._project_map else "single-project",
                "missing_permissions": missing_permissions,
                "gcp_circuit_state": self._gcp.circuit_state.value,
                "project_id": self.project_id,
            },
            "cache": cache_health,
        }

    # ------------------------------------------------------------------
    # Category router compatibility helpers
    # ------------------------------------------------------------------

    async def get_metrics(
        self,
        environment: str,
        category: str,
        period: str,
        ttl: Optional[int] = None,
        **kwargs: Any,
    ) -> Dict[str, Any]:
        """Legacy /router compatibility fetcher."""
        effective_ttl = ttl or self.default_ttl
        target_project, _, _ = self.resolve_environment(environment)
        scope = hashlib.sha256(
            json.dumps([target_project, kwargs], sort_keys=True).encode("utf-8")
        ).hexdigest()[:16]
        cache_key = RedisCache.build_key(environment, category, period, scope)

        async def _fetch() -> Dict[str, Any]:
            return await self._dispatch_category(category, period, project_id=target_project, **kwargs)

        try:
            result, from_cache = await self.cache.get_or_fetch_with_meta(
                key=cache_key,
                fetcher=_fetch,
                ttl=effective_ttl,
                register_prewarm=True,
            )
            if isinstance(result, dict):
                result = dict(result)
                result["data_source"] = "cache" if from_cache else "live"
            return result
        except GCPServiceError as exc:
            return {
                "category": category,
                "period": period,
                "environment": environment,
                "metrics": {},
                "error": str(exc),
                "degraded": True,
                "data_source": "offline",
            }

    async def _dispatch_category(self, category: str, period: str, project_id: Optional[str] = None, **kwargs: Any) -> Dict[str, Any]:
        cat = category.lower()
        monitoring = self._client_for_project(project_id or self.project_id)
        if cat == "cloud":
            return await monitoring.get_compute_metrics(period=period, **kwargs)
        if cat == "database":
            return await monitoring.get_cloudsql_metrics(period=period, **kwargs)
        if cat == "storage":
            return await monitoring.get_storage_metrics(period=period, **kwargs)
        if cat in ("tokens", "token_usage"):
            hours = max(1, _period_to_seconds(period) // 3600)
            res = await monitoring.get_token_usage_logs(hours=hours, **kwargs)
            return res.to_dict()

        metric_types = [(name, mt) for (c, name), mt in METRIC_DESCRIPTORS.items() if c == cat]
        series_map: Dict[str, Any] = {}
        for name, metric_type in metric_types:
            try:
                series_list = await monitoring.query_metric(metric_type=metric_type, period=period)
                for s in series_list:
                    s.category = cat
                    s.metric_name = name
                series_map[name] = [s.to_dict() for s in series_list]
            except Exception as exc:
                series_map[name] = {"error": str(exc)}
        return {"category": category, "period": period, "metrics": series_map}

    async def get_token_usage(self, environment: str, hours: int = 24, ttl: int = 120, **kwargs: Any) -> Dict[str, Any]:
        target_project, _, _ = self.resolve_environment(environment)
        cache_key = RedisCache.build_key(environment, "tokens", f"{hours}h", target_project, "logs")
        async def _fetch():
            res = await self._client_for_project(target_project).get_token_usage_logs(hours=hours, **kwargs)
            return res.to_dict()
        return await self.cache.get_or_fetch(cache_key, _fetch, ttl=ttl)

    async def get_slow_queries(self, environment: str, hours: int = 24, threshold_ms: int = 1000, ttl: int = 60, **kwargs: Any) -> Dict[str, Any]:
        target_project, _, _ = self.resolve_environment(environment)
        scope = hashlib.sha256(json.dumps(kwargs, sort_keys=True).encode("utf-8")).hexdigest()[:16]
        cache_key = RedisCache.build_key(environment, "database", f"{hours}h", target_project, f"slow_queries_{threshold_ms}ms", scope)
        async def _fetch():
            res = await self._client_for_project(target_project).get_slow_query_logs(hours=hours, threshold_ms=threshold_ms, **kwargs)
            return res.to_dict()
        return await self.cache.get_or_fetch(cache_key, _fetch, ttl=ttl)

    async def get_error_logs(self, environment: str, hours: int = 24, ttl: int = 60, **kwargs: Any) -> Dict[str, Any]:
        target_project, _, _ = self.resolve_environment(environment)
        cache_key = RedisCache.build_key(environment, "sla", f"{hours}h", target_project, "error_logs", hashlib.sha256(json.dumps(kwargs, sort_keys=True).encode()).hexdigest()[:16])
        async def _fetch():
            res = await self._client_for_project(target_project).get_error_logs(hours=hours, **kwargs)
            return res.to_dict()
        return await self.cache.get_or_fetch(cache_key, _fetch, ttl=ttl)

    async def prewarm_standard_keys(
        self,
        environments: Sequence[str] = ("PROD", "STAGING"),
        categories: Sequence[str] = ("cloud", "database", "storage"),
        periods: Sequence[str] = ("1h", "24h"),
    ) -> List[str]:
        warmed: List[str] = []
        for env in environments:
            for cat in categories:
                for per in periods:
                    target_project, _, _ = self.resolve_environment(env)
                    scope = hashlib.sha256(json.dumps([target_project, {}], sort_keys=True).encode("utf-8")).hexdigest()[:16]
                    key = RedisCache.build_key(env, cat, per, scope)
                    try:
                        await self.get_metrics(env, cat, per)
                        warmed.append(key)
                    except Exception as exc:
                        logger.warning("[CachedGCPMetricsService] Pre-warm failed for %s: %s", key, exc)
        return warmed
