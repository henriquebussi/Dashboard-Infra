import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from fastapi.testclient import TestClient

from main import app
from services import report_schedule


def test_admin_schedule_and_audit(monkeypatch, tmp_path):
    monkeypatch.setenv("DASHBOARD_STATE_DB", str(tmp_path / "reports.sqlite3"))
    client = TestClient(app)
    config = {
        "recipient": "infra@example.com", "frequency": "daily",
        "environment": "DEV", "period": "24h", "format": "pdf",
    }
    admin = {"Authorization": "Bearer test-admin"}
    viewer = {"Authorization": "Bearer test-viewer"}
    assert client.post("/api/v1/reports/schedules", json=config, headers=viewer).status_code == 403
    response = client.post("/api/v1/reports/schedules", json=config, headers=admin)
    assert response.status_code == 201
    ident = response.json()["id"]
    listed = client.get("/api/v1/reports/schedules", headers=admin)
    assert listed.status_code == 200
    assert listed.json()[0]["recipient"] == config["recipient"]
    assert client.get("/api/v1/reports/schedules", headers=viewer).status_code == 403
    config["frequency"] = "monthly"
    assert client.put(f"/api/v1/reports/schedules/{ident}", json=config, headers=admin).status_code == 200
    assert client.delete(f"/api/v1/reports/schedules/{ident}", headers=viewer).status_code == 403
    assert client.delete(f"/api/v1/reports/schedules/{ident}", headers=admin).status_code == 204
    events = client.get("/api/v1/audit-logs", headers=admin).json()
    changes = [entry for entry in events if entry["targeted_metric"] == f"report_schedule.{ident}"]
    assert len(changes) == 3
    assert all(entry["user_id"] == "admin@example.com" for entry in changes)


def test_failed_delivery_retries_and_does_not_send_demo(monkeypatch, tmp_path):
    monkeypatch.setenv("DASHBOARD_STATE_DB", str(tmp_path / "reports.sqlite3"))
    config = {
        "recipient": "infra@example.com", "frequency": "weekly",
        "environment": "PROD", "period": "7d", "format": "csv",
    }
    ident = report_schedule.save_schedule(config, "admin@dashboard")
    with report_schedule.database() as db:
        db.execute("UPDATE report_schedules SET next_run=? WHERE id=?",
                   (datetime.now(timezone.utc).isoformat(), ident))
    claimed = report_schedule.claim_due()
    assert claimed == (ident, config)
    assert report_schedule.claim_due() is None
    report_schedule.finish(ident, config, RuntimeError("SMTP indisponível"))
    item = report_schedule.list_schedules()[0]
    assert item["last_status"] == "failed"
    assert datetime.fromisoformat(item["next_run"]) > datetime.now(timezone.utc)


def test_report_download_requires_admin(monkeypatch, tmp_path):
    monkeypatch.setenv("DASHBOARD_STATE_DB", str(tmp_path / "reports.sqlite3"))
    client = TestClient(app)
    path = "/api/v1/reports/download?environment=PROD&period=7d&format=pdf"
    assert client.get(path, headers={"Authorization": "Bearer test-viewer"}).status_code == 403
    assert client.get(path, headers={"Authorization": "Bearer test-admin"}).status_code == 503


def test_delivery_status_requires_admin_and_reports_missing_configuration(monkeypatch):
    monkeypatch.delenv("REPORT_SMTP_HOST", raising=False)
    client = TestClient(app)
    path = "/api/v1/reports/schedules/delivery"
    assert client.get(path, headers={"Authorization": "Bearer test-viewer"}).status_code == 403
    assert client.get(path, headers={"Authorization": "Bearer test-admin"}).json() == {"configured": False}
    monkeypatch.setenv("REPORT_SMTP_HOST", "smtp.example.com")
    monkeypatch.setenv("REPORT_SMTP_FROM", "sender@example.com")
    monkeypatch.delenv("REPORT_SMTP_USER", raising=False)
    assert client.get(path, headers={"Authorization": "Bearer test-admin"}).json() == {"configured": True}


@pytest.mark.parametrize(("frequency", "expected"), [
    ("daily", datetime(2026, 12, 11, 12, tzinfo=timezone.utc)),
    ("weekly", datetime(2026, 12, 17, 12, tzinfo=timezone.utc)),
    ("monthly", datetime(2027, 1, 1, 12, tzinfo=timezone.utc)),
])
def test_due_report_sends_smtp_attachment_and_reschedules(monkeypatch, tmp_path, frequency, expected):
    monkeypatch.setenv("DASHBOARD_STATE_DB", str(tmp_path / "reports.sqlite3"))
    monkeypatch.setenv("REPORT_SMTP_HOST", "smtp.example.com")
    monkeypatch.setenv("REPORT_SMTP_FROM", "sender@example.com")
    monkeypatch.setenv("REPORT_SMTP_PORT", "587")
    monkeypatch.setenv("REPORT_SMTP_STARTTLS", "true")
    monkeypatch.delenv("REPORT_SMTP_USER", raising=False)
    current = datetime(2026, 12, 10, 12, tzinfo=timezone.utc)
    monkeypatch.setattr(report_schedule, "now", lambda: current)
    config = {
        "recipient": "infra@example.com", "frequency": frequency,
        "environment": "DEV", "period": "24h", "format": "csv",
    }
    ident = report_schedule.save_schedule(config, "admin@dashboard")
    with report_schedule.database() as db:
        db.execute("UPDATE report_schedules SET next_run=? WHERE id=?", (current.isoformat(), ident))

    overview = AsyncMock(return_value=SimpleNamespace(data_source="cache"))
    app = SimpleNamespace(state=SimpleNamespace(gcp_service=SimpleNamespace(get_overview_payload=overview)))
    content = b"metric,value\nqueries,42\n"
    with (
        patch.object(report_schedule, "export_metrics_report", return_value=(content, "text/csv", "report.csv")),
        patch.object(report_schedule.smtplib, "SMTP") as smtp,
        patch.object(report_schedule.asyncio, "sleep", side_effect=asyncio.CancelledError),
        pytest.raises(asyncio.CancelledError),
    ):
        asyncio.run(report_schedule.run_due(app))

    connection = smtp.return_value.__enter__.return_value
    connection.starttls.assert_called_once()
    connection.send_message.assert_called_once()
    message = connection.send_message.call_args.args[0]
    assert message["To"] == config["recipient"]
    attachment, = message.iter_attachments()
    assert attachment.get_filename() == "report.csv"
    assert attachment.get_payload(decode=True) == content
    filters = overview.await_args.args[0]
    assert filters.environment.value == "DEV"
    assert filters.time_period.value == "24h"
    item, = report_schedule.list_schedules()
    assert item["last_status"] == "sent"
    assert datetime.fromisoformat(item["next_run"]) == expected


def test_claim_blocks_edit_and_deletion_until_delivery_finishes():
    client = TestClient(app, headers={"Authorization": "Bearer test-admin"})
    config = dict(recipient="reader@example.org", environment="PROD", period="7d", frequency="weekly", format="csv")
    ident = report_schedule.save_schedule(config, "tester")
    with report_schedule.database() as db:
        db.execute("UPDATE report_schedules SET next_run=? WHERE id=?", (report_schedule.now().isoformat(), ident))
    assert report_schedule.claim_due() == (ident, config)
    path = f"/api/v1/reports/schedules/{ident}"
    assert client.put(path, json=config).status_code == 409
    assert client.delete(path).status_code == 409
    assert report_schedule.claim_due() is None
    report_schedule.finish(ident, config)
    assert client.delete(path).status_code == 204
