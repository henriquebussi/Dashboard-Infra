"""Read-only Cloud Run traffic and synthetic availability from Cloud Monitoring."""

import asyncio
import json
import logging
import time
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone

from schemas import (
    AvailabilityObservation, GCPObservability, ObservationState as State,
    ServiceObservation, TrafficObservation, TrafficTrend,
)

logger = logging.getLogger(__name__)
REQUEST_COUNT = "run.googleapis.com/request_count"
CHECK_PASSED = "monitoring.googleapis.com/uptime_check/check_passed"
SERVICE_FIELDS = ["resource.labels.location", "resource.labels.service_name"]
REVISION = 'resource.type="cloud_run_revision"'
HISTORY_DAYS = (7, 30, 90)


def http_response_class(label: str) -> str:
    value = label.lower()
    if len(value) == 3 and value[0] in "12345" and value[1:] in {"00", "xx"}:
        return value[0] + "xx"
    return ""


def read_points(client, project, interval, metric, filters, seconds, aligner, groups):
    request = {
        "name": f"projects/{project}",
        "filter": " AND ".join([f'metric.type={json.dumps(metric)}', f'project={json.dumps(project)}', *filters]),
        "interval": interval,
        "view": "FULL",
        "page_size": 10000,
        "aggregation": {
            "alignment_period": {"seconds": seconds},
            "per_series_aligner": aligner,
            "cross_series_reducer": "REDUCE_SUM",
            "group_by_fields": groups,
        },
    }
    deadline = time.monotonic() + 35
    page_token = ""
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("Cloud Monitoring pagination deadline")
        request["page_token"] = page_token
        page = next(iter(client.list_time_series(request=request, retry=None, timeout=min(15, remaining)).pages))
        if page.execution_errors:
            raise RuntimeError("Cloud Monitoring returned partial results")
        for series in page.time_series:
            for point in series.points:
                if type(point.value).pb(point.value).WhichOneof("value") != "int64_value":
                    raise RuntimeError("Cloud Monitoring returned an unexpected count type")
                yield series, point.interval.end_time, point.value.int64_value
        page_token = page.next_page_token
        if not page_token:
            break


def read_traffic(client, project, interval, filters, history=False):
    groups = SERVICE_FIELDS if history else [*SERVICE_FIELDS, "metric.labels.response_code_class"]
    readings = defaultdict(Counter)
    for series, instant, value in read_points(
        client, project, interval, REQUEST_COUNT, [REVISION, *filters],
        86400 if history else 60, "ALIGN_SUM", groups,
    ):
        labels = series.resource.labels
        service = labels["location"], labels["service_name"]
        key = instant if history else (instant, http_response_class(series.metric.labels.get("response_code_class", "")))
        readings[service][key] += value
    return readings


def configured_checks(uptime_client, project):
    page_token = ""
    deadline = time.monotonic() + 20
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("Cloud Monitoring uptime check listing deadline")
        page = next(iter(uptime_client.list_uptime_check_configs(
            request={"parent": f"projects/{project}", "page_token": page_token},
            retry=None, timeout=min(10, remaining),
        ).pages))
        yield from page.uptime_check_configs
        page_token = page.next_page_token
        if not page_token:
            break


def read_checks(client, uptime_client, project, interval, filters, check_map):
    checks = {}
    unlinked = 0
    for config in configured_checks(uptime_client, project):
        check_id = config.name.rsplit("/", 1)[-1]
        resource = config.monitored_resource
        labels = resource.labels
        if resource.type == "cloud_run_revision" and labels.get("location") and labels.get("service_name"):
            checks[check_id] = (labels["location"], labels["service_name"])
        elif not filters and config.name in check_map:
            checks[check_id] = check_map[config.name]
        else:
            unlinked += 1

    counts = {check_id: [0, 0] for check_id in checks}
    if checks:
        # Select only configured IDs and retain each ID through the cross-series sum.
        ids = sorted(checks)
        for index, aligner in enumerate(("ALIGN_COUNT_TRUE", "ALIGN_COUNT_FALSE")):
            for offset in range(0, len(ids), 50):
                check_filter = "(" + " OR ".join(
                    f'metric.labels.check_id={json.dumps(check_id)}' for check_id in ids[offset:offset + 50]
                ) + ")"
                for series, _, value in read_points(
                    client, project, interval, CHECK_PASSED, [*filters, check_filter],
                    3600, aligner, ["metric.labels.check_id"],
                ):
                    counts[series.metric.labels["check_id"]][index] += value
    return checks, counts, unlinked


def traffic_stats(points):
    if points is None:
        return TrafficObservation(state=State.UNAVAILABLE)
    if not points:
        return TrafficObservation(state=State.NO_DATA)
    rounded_minutes = Counter()
    statuses = Counter()
    for (instant, status), count in points.items():
        rounded_minutes[instant] += count
        statuses[http_response_class(status)] += count
    total = sum(statuses.values())
    classified_requests = sum(statuses[status] for status in ("1xx", "2xx", "3xx", "4xx", "5xx"))
    classified = classified_requests == total
    return TrafficObservation(
        state=State.OBSERVED, requests=total, mean_per_minute=total / len(rounded_minutes),
        observed_minutes=len(rounded_minutes), classified_requests=classified_requests,
        last_sample_at=max(rounded_minutes),
        peak_per_minute=max(rounded_minutes.values()),
        errors_4xx=statuses["4xx"] if classified else None,
        errors_5xx=statuses["5xx"] if classified else None,
        rate_4xx=100 * statuses["4xx"] / total if classified and total else None,
        rate_5xx=100 * statuses["5xx"] / total if classified and total else None,
    )


def trend_stats(points, end):
    output = []
    for days in HISTORY_DAYS:
        if points is None:
            output.append(TrafficTrend(days=days, state=State.UNAVAILABLE))
            continue
        middle = end - timedelta(days=days)
        start = middle - timedelta(days=days)
        observed_days = sum(start + timedelta(days=day) in points for day in range(1, 2 * days + 1))
        if observed_days != 2 * days:
            output.append(TrafficTrend(days=days, state=State.NO_DATA, observed_days=observed_days))
            continue
        current = sum(count for instant, count in points.items() if middle < instant <= end)
        previous = sum(count for instant, count in points.items() if start < instant <= middle)
        output.append(TrafficTrend(days=days, state=State.OBSERVED, observed_days=observed_days, current=current, previous=previous,
                                  percent=100 * (current - previous) / previous if previous else None))
    return output


def availability_stats(checks, counts):
    if checks is None:
        return AvailabilityObservation(state=State.UNAVAILABLE)
    if not checks:
        return AvailabilityObservation(state=State.NOT_MONITORED, configured_checks=0)
    passed = sum(counts[check][0] for check in checks)
    probes = passed + sum(counts[check][1] for check in checks)
    return AvailabilityObservation(
        state=State.OBSERVED if probes else State.NO_DATA, configured_checks=len(checks),
        observed_checks=sum(bool(sum(counts[check])) for check in checks),
        passed=passed if probes else None, probes=probes if probes else None,
        percent=100 * passed / probes if probes else None,
    )


async def collect(run, start, end, scope, warning, filters):
    history_end = end.astimezone(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    async def attempt(kind, first, last):
        try:
            return await run(kind, first, last, filters)
        except Exception:
            logger.warning("Observability %s read failed", kind, exc_info=True)
            return None

    traffic, history, uptime = await asyncio.gather(
        attempt("traffic", start, end), attempt("history", history_end - timedelta(days=180), history_end),
        attempt("uptime", start, end),
    )
    checks, counts, unlinked = uptime if uptime is not None else ({}, {}, None)
    services = set(traffic or {}) | set(history or {})
    if not filters:
        services.update(checks.values())
    scoped_checks = {check: service for check, service in checks.items() if service in services}
    combined_traffic, combined_history = Counter(), Counter()
    rows = []
    for region, service in sorted(services):
        key = region, service
        points = traffic.get(key, {}) if traffic is not None else None
        historical = history.get(key, {}) if history is not None else None
        combined_traffic.update(points or {})
        combined_history.update(historical or {})
        rows.append(ServiceObservation(
            region=region, service=service, traffic=traffic_stats(points),
            growth=trend_stats(historical, history_end),
            availability=availability_stats(
                [check for check, target in scoped_checks.items() if target == key] if uptime is not None else None,
                counts,
            ),
        ))
    if history:
        common_days = set.intersection(*(set(points) for points in history.values()))
        combined_history = {day: combined_history[day] for day in common_days}
    return GCPObservability(
        collected_at=datetime.now(timezone.utc),
        start=start, end=end, history_end=history_end, scope=scope, warning=warning, unlinked_checks=unlinked,
        services=rows, total=ServiceObservation(
            traffic=traffic_stats(combined_traffic if traffic is not None else None),
            growth=trend_stats(combined_history if history is not None else None, history_end),
            availability=availability_stats(list(scoped_checks) if uptime is not None else None, counts),
        ),
    )
