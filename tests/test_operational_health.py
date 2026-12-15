import csv
import io
from types import SimpleNamespace
from unittest.mock import AsyncMock

import openpyxl
import pytest
from fastapi.testclient import TestClient

from main import app
from schemas import MetricStatus
from services.export_service import export_metrics_report
from services.metrics_store import MetricsStore

VIEWER = {"Authorization": "Bearer test-viewer"}
ADMIN = {"Authorization": "Bearer test-admin"}


@pytest.fixture
def payload():
    report = MetricsStore().get_overview_payload()
    report.data_source = "unavailable"
    report.active_alerts = []
    for category in (report.database, report.cloud, report.storage, report.processing, report.tokens, report.sla):
        for reading in category.operational_readings():
            reading.available = False
            reading.source = "unavailable"
            reading.status = MetricStatus.CRITICAL
    return report


def test_empty_operation_reports_no_coverage_in_all_formats(payload):
    assert payload.aggregate_status == "NO_COVERAGE"
    assert payload.cloud.overall_status == "NO_COVERAGE"
    assert payload.model_dump(mode="json")["monitoring_summary"]["collection"] == "no_samples"

    data, _, _ = export_metrics_report(payload, "csv")
    rows = list(csv.reader(io.StringIO(data.decode("utf-8-sig"))))
    assert ["# Overall Status", "NO_COVERAGE"] in rows
    assert ["# Saúde operacional", "Sem cobertura"] in rows
    assert ["# Coleta do resumo", "Sem amostras"] in rows

    data, _, _ = export_metrics_report(payload, "xlsx")
    workbook = openpyxl.load_workbook(io.BytesIO(data))
    assert ("Saúde operacional", "Sem cobertura") in [row[:2] for row in workbook["Executive Overview"].values]
    assert "Sem cobertura" in workbook["Cloud & Compute"]["A2"].value

    data, _, _ = export_metrics_report(payload, "pdf")
    assert data.startswith(b"%PDF")


def test_api_success_and_estimates_do_not_provide_operational_coverage(payload):
    payload.sla.api_success_percent = payload.sla.availability_percent.model_copy(update={
        "available": True, "source": "gcp", "current_value": 99.99,
    })
    payload.cloud.estimated_cost_usd.available = True
    payload.cloud.estimated_cost_usd.source = "estimated"
    summary = payload.summarize_monitoring()
    assert (summary.health, summary.observed, summary.collection) == ("NO_COVERAGE", 0, "partial")


def test_partial_and_failed_collection_are_independent_of_health(payload):
    payload.cloud.cpu_percent.metadata = {"collection_failed": True}
    assert payload.summarize_monitoring().collection == "failed"
    payload.database.qps.available = True
    payload.database.qps.source = "cache"
    summary = payload.summarize_monitoring()
    assert (summary.health, summary.observed, summary.failed, summary.collection) == ("CRITICAL", 1, 1, "partial")
    payload.database.qps.status = MetricStatus.HEALTHY
    assert payload.summarize_monitoring().health == "HEALTHY"


def test_overview_and_performance_report_agree_when_scope_has_no_samples(payload, monkeypatch):
    monkeypatch.setattr(app.state, "gcp_service", SimpleNamespace(get_overview_payload=AsyncMock(return_value=payload)), raising=False)
    with_client = TestClient(app)
    response = with_client.get("/api/v1/metrics/overview", headers=VIEWER)
    assert response.status_code == 200
    assert response.json()["monitoring_summary"]["health"] == "NO_COVERAGE"
    report = with_client.get("/api/v1/reports/download?environment=PROD&period=24h&format=csv", headers=ADMIN)
    assert report.status_code == 200
    assert "# Saúde operacional,Sem cobertura" in report.text


def test_cloud_sql_availability_preserves_precision_and_scope_in_reports(payload):
    reading = payload.sla.availability_percent
    reading.available = True
    reading.source = "gcp"
    reading.current_value = 99.96
    reading.gcp_metric_types = ["cloudsql.googleapis.com/database/up"]
    data, _, _ = export_metrics_report(payload, "csv")
    rows = list(csv.reader(io.StringIO(data.decode("utf-8-sig"))))
    assert ["# Escopo da disponibilidade", "Cloud SQL"] in rows
    reading_row = next(row for row in rows if "platform.availability_percent" in row)
    assert float(reading_row[3]) == 99.96
