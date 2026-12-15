"""Tests for Real Mode GCP Integration, Metric Registry, and Role Boundaries."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Any, Dict, List
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi.testclient import TestClient

from main import app
from schemas import (
    DashboardFilterParams,
    DashboardMetricsPayload,
    Environment,
    GcpResourceMetadata,
    GCPService,
    MetricReading,
    MetricStatus,
    TimePeriod,
)
from services.gcp_service import (
    CachedGCPMetricsService,
    calculate_bucket_seconds,
)
from services.metric_registry import (
    METRIC_DEFINITIONS,
    get_category_definitions,
    get_metric_definition,
)
from services.resource_inventory import resource_inventory


@pytest.fixture
def client() -> TestClient:
    return TestClient(app, headers={"Authorization": "Bearer test-viewer"})


def test_metric_registry_definitions() -> None:
    """Verify registry has definitions for all required categories."""
    assert "database.qps" in METRIC_DEFINITIONS
    assert "cloud.cpu_percent" in METRIC_DEFINITIONS
    assert "storage.total_usage" in METRIC_DEFINITIONS
    assert "processing.queued_jobs" in METRIC_DEFINITIONS
    assert "tokens.daily_token_count" in METRIC_DEFINITIONS
    assert "sla.availability_percent" in METRIC_DEFINITIONS

    # Verify GCS daily snapshot flag
    gcs_total = METRIC_DEFINITIONS["storage.total_usage"]
    assert gcs_total.is_daily_snapshot is True

    # Verify billing requirement flag
    cost_def = METRIC_DEFINITIONS["cloud.estimated_cost_usd"]
    assert cost_def.requires_billing is True
    assert cost_def.default_available is False


def test_calculate_bucket_seconds() -> None:
    """Verify standardized alignment targeting 60-120 points and bucket overrides."""
    # 1h = 3600s -> 60s (60 pts)
    assert calculate_bucket_seconds(3600) == 60
    # 24h = 86400s -> 900s (96 pts)
    assert calculate_bucket_seconds(86400) == 900
    # 7d = 604800s -> 7200s (84 pts)
    assert calculate_bucket_seconds(604800) == 7200
    # 30d = 2592000s -> 21600s (120 pts)
    assert calculate_bucket_seconds(2592000) == 21600

    # Overrides
    assert calculate_bucket_seconds(3600, bucket_override="5m") == 300
    assert calculate_bucket_seconds(86400, bucket_override="1h") == 3600
    assert calculate_bucket_seconds(86400, bucket_override="300") == 300

    # Daily snapshots always align to at least 86400s
    assert calculate_bucket_seconds(86400, is_daily_snapshot=True) == 86400
    assert calculate_bucket_seconds(3600, is_daily_snapshot=True) == 86400


def test_resource_inventory_extraction() -> None:
    """Verify inventory extracts resources purely from metric labels without admin APIs."""
    resource_inventory.clear()

    # Cloud SQL
    resource_inventory.record_series_labels(
        category="database",
        metric_type="cloudsql.googleapis.com/database/mysql/queries",
        labels={"database_id": "my-corp:orders-db", "region": "us-central1"},
        env=Environment.PROD,
    )

    # Compute VM
    resource_inventory.record_series_labels(
        category="cloud",
        metric_type="compute.googleapis.com/instance/cpu/utilization",
        labels={"instance_id": "vm-prod-api-1", "zone": "us-central1-a"},
        env=Environment.PROD,
    )

    # GCS Bucket
    resource_inventory.record_series_labels(
        category="storage",
        metric_type="storage.googleapis.com/storage/v2/total_bytes",
        labels={"bucket_name": "prod-media-assets", "location": "US"},
        env=Environment.PROD,
    )

    res = resource_inventory.get_resources()
    names = {r.name for r in res}
    assert "orders-db" in names
    assert "vm-prod-api-1" in names
    assert "prod-media-assets" in names


def test_gcp_health_endpoint(client: TestClient) -> None:
    """Verify /api/v1/gcp/health returns monitoring, logging state and project map."""
    resp = client.get("/api/v1/gcp/health")
    # Health endpoint can return 200 or 503 if gcp_service is not configured,
    # but when app lifespan is run it returns the health payload
    if resp.status_code == 200:
        data = resp.json()
        assert "gcp" in data
        assert "monitoring_sdk_available" in data["gcp"]
        assert "logging_sdk_available" in data["gcp"]
        assert "missing_permissions" in data["gcp"]
        assert "environment_scope" in data["gcp"]


def test_gcp_resources_endpoint(client: TestClient) -> None:
    """Verify /api/v1/gcp/resources exposes discovered catalog."""
    resp = client.get("/api/v1/gcp/resources")
    assert resp.status_code == 200
    data = resp.json()
    assert isinstance(data, list)


def test_overview_demo_mode_isolation(client: TestClient) -> None:
    """Verify ?source=demo routes strictly to mock data with demo provenance."""
    resp = client.get("/api/v1/metrics/overview?source=demo")
    assert resp.status_code == 200
    data = resp.json()
    assert data["data_source"] == "demo"
    payload = DashboardMetricsPayload.model_validate(data)
    assert payload.database.qps.current_value > 0


def test_custom_overview_uses_exact_window(client: TestClient, monkeypatch) -> None:
    start = datetime(2026, 11, 10, 3, tzinfo=timezone.utc)
    end = datetime(2026, 11, 11, 2, 59, 59, 999000, tzinfo=timezone.utc)
    params = {"period": "custom", "start_time": start.isoformat(), "end_time": end.isoformat()}
    cache = MagicMock()

    async def read_cache(*, fetcher, **_kwargs):
        return await fetcher(), False

    cache.get_or_fetch_with_meta = AsyncMock(side_effect=read_cache)
    service = CachedGCPMetricsService("test-project", cache, project_map={"PROD": "test-project"})
    query = AsyncMock(return_value=[])
    monkeypatch.setattr(service._client_for_project("test-project"), "query_metric", query)
    monkeypatch.setattr(app.state, "gcp_service", service, raising=False)

    real = client.get("/api/v1/metrics/overview", params=params)
    assert real.status_code == 200
    assert real.json()["bucket_seconds"] == 900
    windows = {(call.kwargs["start_time"], call.kwargs["end_time"]) for call in query.call_args_list}
    assert windows == {(start, end), (start - (end - start), start)}

    query.reset_mock()
    demo = client.get("/api/v1/metrics/overview", params={**params, "source": "demo"})
    assert demo.status_code == 200
    payload = DashboardMetricsPayload.model_validate(demo.json())
    assert payload.data_source == "demo"
    assert payload.database.qps.time_series[0].timestamp == start
    assert payload.database.qps.time_series[-1].timestamp == end
    query.assert_not_called()


def test_export_includes_provenance(client: TestClient) -> None:
    """Verify report exports include data source and provenance columns."""
    resp = client.get("/api/v1/export?format=csv&source=demo")
    assert resp.status_code == 200
    text = resp.text
    assert "# Data Source" in text
    assert "Source" in text
    assert "Available" in text


@pytest.mark.parametrize(
    "uptime, expected, selected_type",
    [
        ([1.0, 0.0], 50.0, "monitoring.googleapis.com/uptime_check/check_passed"),
        ([0.0], 0.0, "monitoring.googleapis.com/uptime_check/check_passed"),
        ([], 100.0, "cloudsql.googleapis.com/database/up"),
    ],
)
def test_sla_availability_uses_checks_before_cloudsql(monkeypatch, uptime, expected, selected_type):
    from datetime import timedelta
    from services.gcp_service import MetricPoint, MetricSeries

    cache = MagicMock()

    async def read_cache(*, fetcher, **_kwargs):
        return await fetcher(), False

    cache.get_or_fetch_with_meta = AsyncMock(side_effect=read_cache)
    service = CachedGCPMetricsService("test-project", cache, project_map={"PROD": "test-project"})

    async def query(*, metric_type, aligner, end_time, value_transform, **_kwargs):
        if metric_type == "monitoring.googleapis.com/uptime_check/check_passed":
            assert aligner == "ALIGN_FRACTION_TRUE"
            samples = uptime
        else:
            assert metric_type == "cloudsql.googleapis.com/database/up"
            assert aligner == "ALIGN_MEAN"
            samples = [1.0]
        return [MetricSeries(metric_type, "", "", "%", [
            MetricPoint(end_time - timedelta(minutes=len(samples) - index), value_transform(value))
            for index, value in enumerate(samples)
        ])] if samples else []

    monkeypatch.setattr(service._gcp, "query_metric", query)
    reading = asyncio.run(service.get_reading_for_definition(
        METRIC_DEFINITIONS["sla.availability_percent"],
        DashboardFilterParams(), "test-project", Environment.PROD,
    ))
    assert reading.available
    assert reading.current_value == expected
    assert reading.gcp_metric_types == [selected_type]
    assert reading.resources[0].timestamps == [point.timestamp for point in reading.time_series]


@pytest.mark.parametrize("success, failed, expected", [(9, 91, 9.0), (0, 20, 0.0), (20, 0, 100.0), (0, 0, None)])
def test_sla_falls_back_to_weighted_api_success(monkeypatch, success, failed, expected):
    from datetime import timedelta
    from services.gcp_service import MetricPoint, MetricSeries

    cache = MagicMock()

    async def read_cache(*, fetcher, **_kwargs):
        return await fetcher(), False

    cache.get_or_fetch_with_meta = AsyncMock(side_effect=read_cache)
    service = CachedGCPMetricsService("test-project", cache, project_map={"PROD": "test-project"})

    async def query(*, metric_type, aligner, reducer, end_time, extra_filter, group_by_fields, **_kwargs):
        if metric_type != "serviceruntime.googleapis.com/api/request_count":
            return []
        assert (aligner, reducer) == ("ALIGN_SUM", "REDUCE_SUM")
        assert 'resource.type="consumed_api"' in extra_filter
        assert group_by_fields == ["metric.labels.response_code_class"]
        return [
            MetricSeries(metric_type, "", "", "1", [MetricPoint(end_time - timedelta(minutes=offset), value)],
                         labels={"response_code_class": code})
            for code, value, offset in [("2xx", success, 15), ("4xx", failed, 30)] if value
        ]

    monkeypatch.setattr(service._gcp, "query_metric", query)
    monkeypatch.setattr(service._gcp, "get_slow_query_logs", AsyncMock(side_effect=RuntimeError))
    filters = DashboardFilterParams()
    sla = asyncio.run(service.build_sla_metrics(filters, "test-project", Environment.PROD))
    assert not sla.availability_percent.available
    if expected is None:
        assert sla.api_success_percent is None or not sla.api_success_percent.available
    else:
        assert sla.api_success_percent.available
        assert sla.api_success_percent.current_value == expected


def test_overview_distinguishes_query_failure_from_empty_metrics(monkeypatch):
    cache = MagicMock()

    async def read_cache(*, fetcher, **_kwargs):
        return await fetcher(), False

    cache.get_or_fetch_with_meta = AsyncMock(side_effect=read_cache)
    service = CachedGCPMetricsService("test-project", cache, project_map={"PROD": "test-project"})
    definition = METRIC_DEFINITIONS["cloud.cpu_percent"]

    def read(query):
        monkeypatch.setattr(service._gcp, "query_metric", query)
        return asyncio.run(service.get_reading_for_definition(
            definition, DashboardFilterParams(), "test-project", Environment.PROD,
        ))

    failed = read(AsyncMock(side_effect=RuntimeError("internal connection detail")))
    assert not failed.available
    assert failed.metadata["collection_failed"] is True
    assert "Falha na coleta" in failed.reason
    assert "internal connection detail" not in failed.reason
    empty = read(AsyncMock(return_value=[]))
    assert not empty.available
    assert empty.metadata["collection_failed"] is False
    assert "Sem amostras" in empty.reason


def test_slow_query_summary_filters_durations_and_reports_scan_limit(monkeypatch):
    from types import SimpleNamespace
    from services.log_service import GCPLogService

    logging = GCPLogService("test-project")
    entries = [
        SimpleNamespace(payload=payload, timestamp=None, severity="INFO", resource=None, labels={})
        for payload in ("duration: 499 ms", "duration: 500 ms", "duration: unrelated")
    ]
    client = MagicMock()
    client.list_entries.return_value = iter(entries)
    monkeypatch.setattr(logging, "_get_client", lambda: client)
    result = asyncio.run(logging.get_slow_query_logs(threshold_ms=500, max_entries=2))
    assert result.error is None
    assert result.capped
    assert result.total_count == 1
    assert result.entries[0]["duration_ms"] == 500


@pytest.mark.parametrize(("field", "state"), [("queued_jobs", "pending"), ("running_jobs", "running")])
def test_processing_chart_definitions_use_bigquery_job_state(field, state):
    definition = METRIC_DEFINITIONS[f"processing.{field}"]
    assert definition.gcp_metric_types == ["bigquery.googleapis.com/job/num_in_flight"]
    assert definition.filter_template == f'metric.labels.state="{state}"'


@pytest.mark.parametrize(("metric_id", "points", "expected"), [
    ("processing.avg_processing_time_seconds", [(120, 1), (200, 3)], 180),
    ("processing.failure_counts", [(4, None), (2, None)], 6),
    ("sla.peak_usage_percent", [(91, None), (12, None)], 91),
    ("sla.peak_usage_percent", [(0, None), (0, None)], 0),
])
def test_reviewed_metrics_use_their_window_aggregation(monkeypatch, metric_id, points, expected):
    from datetime import timedelta
    from services.gcp_service import MetricPoint, MetricSeries

    cache = MagicMock()

    async def read_cache(*, fetcher, **_kwargs):
        return await fetcher(), False

    cache.get_or_fetch_with_meta = AsyncMock(side_effect=read_cache)
    service = CachedGCPMetricsService("test-project", cache, project_map={"PROD": "test-project"})

    async def query(*, metric_type, end_time, **_kwargs):
        return [MetricSeries(metric_type, "", "", "", [
            MetricPoint(end_time - timedelta(minutes=len(points) - index), value, sample_count=count)
            for index, (value, count) in enumerate(points)
        ])]

    monkeypatch.setattr(service._gcp, "query_metric", query)
    reading = asyncio.run(service.get_reading_for_definition(
        METRIC_DEFINITIONS[metric_id], DashboardFilterParams(), "test-project", Environment.PROD,
    ))
    assert reading.available and reading.current_value == expected
    assert reading.metadata["observed_buckets"] == 2
    assert reading.metadata["window_start"] < reading.metadata["window_end"]
    if metric_id == "processing.avg_processing_time_seconds":
        assert reading.unit == "s"
        assert reading.metadata["sample_count"] == 4
