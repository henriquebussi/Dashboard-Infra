import asyncio
from collections import Counter
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import Mock

from fastapi.testclient import TestClient
from google.cloud import monitoring_v3

from main import app
from services.gcp_observability import CHECK_PASSED, REQUEST_COUNT, collect, read_checks, read_traffic, traffic_stats, trend_stats
from services.gcp_service import GCPMonitoringService

END = datetime(2026, 12, 14, tzinfo=timezone.utc)
START = END - timedelta(hours=1)
SERVICE = ("us-central1", "dashboard")
OTHER = ("southamerica-east1", "dashboard")


def test_traffic_pages_include_all_revisions_and_keep_minute_and_class():
    def page(classification, revision, count, token=""):
        series = monitoring_v3.TimeSeries(
            resource={"type": "cloud_run_revision", "labels": {
                "location": SERVICE[0], "service_name": SERVICE[1], "revision_name": revision,
            }},
            metric={"labels": {"response_code_class": classification}},
            points=[{"interval": {"end_time": END}, "value": {"int64_value": count}}],
        )
        return SimpleNamespace(pages=iter([SimpleNamespace(
            time_series=[series], next_page_token=token, execution_errors=[],
        )]))

    client = Mock()
    requests = []
    pages = iter([page("2xx", "rev-1", 8, "next"), page("5xx", "rev-2", 2)])

    def list_series(request, **kwargs):
        requests.append(monitoring_v3.ListTimeSeriesRequest(request))
        return next(pages)

    client.list_time_series.side_effect = list_series
    interval = GCPMonitoringService._build_interval(START, END)
    result = read_traffic(client, "test-project", interval, ['resource.labels.env="STAGING"'])
    assert result[SERVICE] == {(END, "2xx"): 8, (END, "5xx"): 2}
    first, second = requests
    assert REQUEST_COUNT in first.filter and 'resource.type="cloud_run_revision"' in first.filter
    assert 'resource.labels.env="STAGING"' in first.filter
    assert list(first.aggregation.group_by_fields) == [
        "resource.labels.location", "resource.labels.service_name", "metric.labels.response_code_class",
    ]
    assert first.aggregation.alignment_period.seconds == 60
    assert second.page_token == "next" and second.interval == first.interval


def test_uptime_checks_are_listed_then_both_boolean_outcomes_are_read():
    client, uptime = Mock(), Mock()
    interval = GCPMonitoringService._build_interval(START, END)
    uptime.list_uptime_check_configs.return_value = SimpleNamespace(pages=iter([
        SimpleNamespace(uptime_check_configs=[], next_page_token=""),
    ]))
    assert read_checks(client, uptime, "test-project", interval, [], {}) == ({}, {}, 0)
    client.list_time_series.assert_not_called()

    config = monitoring_v3.UptimeCheckConfig(
        name="projects/test-project/uptimeCheckConfigs/check-id",
        monitored_resource={"type": "uptime_url", "labels": {"host": "example.org"}},
    )
    uptime.list_uptime_check_configs.return_value = SimpleNamespace(pages=iter([
        SimpleNamespace(uptime_check_configs=[config], next_page_token=""),
    ]))
    def measured(request, **_kwargs):
        query = monitoring_v3.ListTimeSeriesRequest(request)
        assert CHECK_PASSED in query.filter and 'metric.labels.check_id="check-id"' in query.filter
        count = 4 if query.aggregation.per_series_aligner.name == "ALIGN_COUNT_TRUE" else 1
        series = monitoring_v3.TimeSeries(metric={"labels": {"check_id": "check-id"}},
            points=[{"interval": {"end_time": END}, "value": {"int64_value": count}}])
        return SimpleNamespace(pages=iter([SimpleNamespace(
            time_series=[series], execution_errors=[], next_page_token="",
        )]))
    client.list_time_series.side_effect = measured
    checks, counts, unlinked = read_checks(client, uptime, "test-project", interval, [], {config.name: SERVICE})
    assert checks == {"check-id": SERVICE}
    assert counts == {"check-id": [4, 1]}
    assert unlinked == 0


def test_consolidation_uses_simultaneous_peaks_and_weighted_rates():
    traffic = {
        SERVICE: Counter({(END, "5xx"): 2, (START + timedelta(minutes=1), "2xx"): 8}),
        OTHER: Counter({(END, "4xx"): 20, (END, "2xx"): 10}),
    }
    async def run(kind, _first, _last, _filters):
        return {
            "traffic": traffic, "history": {},
            "uptime": ({"check": SERVICE, "quiet": OTHER}, {"check": [0, 2], "quiet": [0, 0]}, 1),
        }[kind]

    result = asyncio.run(collect(run, START, END, "project-mapped", None, []))
    assert result.total.traffic.requests == 40
    assert result.total.traffic.peak_per_minute == 32
    assert result.total.traffic.mean_per_minute == 40 / 2
    assert result.total.traffic.observed_minutes == 2
    assert result.total.traffic.classified_requests == 40
    assert result.total.traffic.rate_4xx == 50
    assert result.total.traffic.rate_5xx == 5
    assert result.total.availability.percent == 0
    assert result.total.availability.probes == 2
    assert result.total.availability.observed_checks == 1
    assert result.services[0].availability.state == "no_data"
    assert result.services[1].availability.state == "observed"


def test_history_requires_equivalent_observed_windows_and_zero_denominator_is_absent():
    points = Counter({END - timedelta(days=day): 2 if day < 7 else 0 for day in range(14)})
    short, medium, long = trend_stats(points, END)
    assert (short.current, short.previous, short.percent) == (14, 0, None)
    assert medium.state == long.state == "no_data"
    assert trend_stats(None, END)[0].state == "unavailable"
    long_history = Counter({END - timedelta(days=day): 180 - day for day in range(180)})
    for trend in trend_stats(long_history, END):
        assert trend.current - trend.previous == trend.days ** 2
        assert trend.percent == 100 * trend.days ** 2 / trend.previous
    del long_history[END - timedelta(days=3)]
    short = trend_stats(long_history, END)[0]
    assert short.state == "no_data"
    assert short.observed_days == 13


def test_total_survives_missing_response_class_and_measured_zero_is_preserved():
    unknown = traffic_stats({(END, ""): 5})
    assert unknown.requests == 5
    assert unknown.errors_4xx is None and unknown.rate_5xx is None
    measured_zero = traffic_stats({(END, "2xx"): 0})
    assert measured_zero.requests == measured_zero.errors_4xx == measured_zero.peak_per_minute == 0
    assert measured_zero.rate_4xx is None


def test_no_monitoring_is_different_from_a_failed_check_listing():
    async def run(kind, _first, _last, filters):
        if kind == "uptime":
            if filters:
                raise RuntimeError("denied")
            return {}, {}, 2
        return {}
    empty = asyncio.run(collect(run, START, END, "single-project", None, []))
    denied = asyncio.run(collect(run, START, END, "label-filtered", None, ["scope"]))
    assert empty.total.traffic.requests is None
    assert empty.total.availability.state == "not_monitored" and empty.unlinked_checks == 2
    assert denied.total.availability.state == "unavailable" and denied.unlinked_checks is None


def test_observability_enforces_session_and_date_range():
    client = TestClient(app)
    route = "/api/v1/gcp/observability"
    assert client.get(route).status_code == 401
    headers = {"Authorization": "Bearer test-viewer"}
    assert client.get(route, params={"period": "custom"}, headers=headers).status_code == 422
    assert client.get(route, params={"period": "custom", "start_time": END.isoformat(),
                                    "end": START.isoformat()}, headers=headers).status_code == 422


def test_observability_route_passes_environment_and_exact_window(monkeypatch):
    from unittest.mock import AsyncMock
    from schemas import Environment, TimePeriod

    async def empty(kind, *_args):
        return ({}, {}, 0) if kind == "uptime" else {}

    payload = asyncio.run(collect(empty, START, END, "project-mapped", None, []))
    service = AsyncMock(return_value=payload)
    monkeypatch.setattr(app.state, "gcp_service", SimpleNamespace(observability=service), raising=False)
    response = TestClient(app).get("/api/v1/gcp/observability", params={
        "period": "custom", "env": "STAGING", "start_time": START.isoformat(), "end": END.isoformat(),
    }, headers={"Authorization": "Bearer test-viewer"})
    assert response.status_code == 200
    service.assert_awaited_once_with(Environment.STAGING, TimePeriod.CUSTOM, START, END)
    assert response.json()["total"]["traffic"]["requests"] is None
    assert response.json()["total"]["availability"]["state"] == "not_monitored"


def test_traffic_counts_accept_numeric_classes_without_treating_gaps_as_zero():
    data = traffic_stats({(START, "200"): 96, (END, "400"): 3, (END, "5xx"): 1})
    assert (data.errors_4xx, data.errors_5xx, data.rate_4xx, data.rate_5xx) == (3, 1, 3, 1)
    assert data.mean_per_minute == 50
    assert data.peak_per_minute == 96
    assert data.observed_minutes == 2
    assert data.last_sample_at == END
