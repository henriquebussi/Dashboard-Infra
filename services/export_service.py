"""Export Service for GCP FinOps Observatory.

Provides functional utility methods to convert JSON metric datasets and
DashboardMetricsPayload objects into formatted CSV bytes, multi-tab Excel
workbooks (using OpenPyXL / Pandas), and executive PDF summary layouts (using ReportLab).
"""

from __future__ import annotations

import csv
import io
from datetime import datetime, timezone
from enum import Enum
from typing import Any, Dict, List, Tuple, Union

import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from services.pdf_report import overview_pdf

from schemas import (
    DashboardMetricsPayload,
    MetricReading,
    OperationalHealth,
    summarize_monitoring,
)


class ExportFormat(str, Enum):
    """Supported file export formats."""

    CSV = "csv"
    XLSX = "xlsx"
    PDF = "pdf"


# ----------------------------------------------------------------------------
# Dataset Normalization Helpers
# ----------------------------------------------------------------------------


def _extract_metric_rows(payload: DashboardMetricsPayload) -> List[Dict[str, Any]]:
    """Flatten category metrics into a normalized tabular row structure."""
    rows: List[Dict[str, Any]] = []

    categories = [
        ("Database", payload.database),
        ("Cloud & Compute", payload.cloud),
        ("Storage & IOPS", payload.storage),
        ("Batch Processing", payload.processing),
        ("Token Usage & AI", payload.tokens),
        ("Platform SLA", payload.sla),
    ]

    for cat_name, cat_obj in categories:
        for row in _category_rows(cat_obj, payload.data_source):
            rows.append({"category": cat_name, "metric_id": f"{cat_name.lower().split()[0]}.{row.pop('field')}", **row})

    return rows


_REVIEWED_READING_LABELS = {
    "avg_processing_time_seconds": "Duração média de consultas bem-sucedidas · BigQuery",
    "failure_counts": "Consultas com falha · BigQuery",
    "availability_percent": "Disponibilidade média dos alvos observados",
    "peak_usage_percent": "Pico observado de CPU · Compute Engine",
    "error_counts_4xx_5xx": "Erros HTTP 4xx / 5xx · Plataforma",
    "growth_trend_percent": "Crescimento do tráfego · Plataforma",
}


def _category_rows(category, source):
    rows = []
    for name, reading in category:
        if not isinstance(reading, MetricReading):
            continue
        available = reading.available and reading.source != "unavailable"
        cost = reading.cost
        if cost is not None:
            available = cost.amount is not None
        change = reading.change_percentage if available else None
        metadata = reading.metadata
        context = [reading.reason] if reading.reason else []
        if reading.gcp_metric_types:
            context.append("Fonte: " + ", ".join(reading.gcp_metric_types))
        if metadata.get("window_start") and metadata.get("window_end"):
            context.append(f"Janela: {metadata['window_start']} a {metadata['window_end']}")
        if metadata.get("observed_buckets") is not None:
            context.append(f"Cobertura: {metadata['observed_buckets']} intervalos observados")
        if metadata.get("sample_count") is not None:
            context.append(f"Amostras: {metadata['sample_count']}")
        if metadata.get("collected_at"):
            context.append(f"Coleta: {metadata['collected_at']}")
        label = name.replace("_", " ").title()
        rows.append({
            "metric": _REVIEWED_READING_LABELS.get(name, label) if source != "demo" else label,
            "field": name,
            "current_value": reading.current_value if available else "Indisponível",
            "unit": getattr(reading.unit, "value", reading.unit),
            "status": reading.status.value if available and (source == "demo" or reading.source in ("gcp", "cache")) else "N/A",
            "change_pct": f"{change:+.1f}%" if change is not None else "N/A",
            "source": "demo" if source == "demo" else reading.source if available else "unavailable",
            "available": "Sim" if available else "Não",
            "reason": " · ".join(context),
        })
    return rows


def _monitoring_rows(payload: DashboardMetricsPayload):
    summary = payload.summarize_monitoring()
    collection = {
        "complete": "Coleta concluída",
        "partial": "Coleta parcial",
        "no_samples": "Sem amostras",
        "failed": "Falha na coleta",
        "demo": "Demonstração",
    }[summary.collection]
    availability = payload.sla.availability_percent
    metric = next(iter(availability.gcp_metric_types), "") if availability else ""
    if payload.data_source == "demo":
        availability_scope = "Demonstração"
    elif not availability.available or availability.source not in ("gcp", "cache"):
        availability_scope = "Sem medição"
    elif metric.startswith("cloudsql.googleapis.com/"):
        availability_scope = "Cloud SQL"
    elif metric.startswith("monitoring.googleapis.com/uptime_check/"):
        availability_scope = "Alvos dos testes de disponibilidade"
    else:
        availability_scope = "Escopo monitorado"
    rows = [
        ("Saúde operacional", summary.health.label),
        ("Cobertura operacional", f"{summary.observed} de {summary.total} indicadores"),
        ("Coleta do resumo", collection),
        ("Origem do resumo", {
            "gcp": "Cloud Monitoring e Logging", "cache": "Cache GCP", "demo": "Demonstração",
            "estimated": "Estimativa", "unavailable": "Indisponível",
        }.get(payload.data_source, payload.data_source)),
        ("Falhas de coleta", summary.failed),
        ("Escopo da disponibilidade", availability_scope),
    ]
    api_success = payload.sla.api_success_percent
    if api_success and api_success.available and api_success.source in ("gcp", "cache"):
        rows.append(("Respostas 2xx das APIs GCP (%)", api_success.current_value))
    return rows


# ----------------------------------------------------------------------------
# 1. CSV Export Handler
# ----------------------------------------------------------------------------


def to_csv_bytes(payload: DashboardMetricsPayload) -> bytes:
    """Convert metric dataset into structured, human-readable CSV bytes.

    Includes metadata header, formatted metric summary rows, and active alert rules.
    """
    output = io.StringIO()
    writer = csv.writer(output, lineterminator="\n")

    # Header section
    writer.writerow(["# GCP FINOPS & INFRASTRUCTURE OBSERVATORY REPORT"])
    writer.writerow(["# Generated UTC", datetime.now(timezone.utc).isoformat()])
    writer.writerow(["# Environment", payload.filter_params.environment.value])
    writer.writerow(["# Time Period", payload.filter_params.time_period.value])
    writer.writerow(["# Overall Status", payload.aggregate_status.value])
    writer.writerows((f"# {label}", value) for label, value in _monitoring_rows(payload))
    writer.writerow(["# Data Source", getattr(payload, "data_source", "gcp")])
    if getattr(payload, "environment_scope", None):
        writer.writerow(["# Environment Scope", payload.environment_scope])
    writer.writerow([])

    # Metrics section
    writer.writerow(["--- METRIC READINGS SUMMARY ---"])
    writer.writerow(
        [
            "Category",
            "Metric Name",
            "Metric Key",
            "Current Value",
            "Unit",
            "Status",
            "Change",
            "Source",
            "Available",
            "Reason",
        ]
    )

    rows = _extract_metric_rows(payload)
    for r in rows:
        writer.writerow(
            [
                r["category"],
                r["metric"],
                r["metric_id"],
                r["current_value"],
                r["unit"],
                r["status"],
                r["change_pct"],
                r["source"],
                r["available"],
                r["reason"],
            ]
        )

    # Alerts section
    writer.writerow([])
    writer.writerow(["--- ACTIVE ALERTS & ACTIONABLE RECOMMENDATIONS ---"])
    writer.writerow(
        [
            "Rule ID",
            "Target Metric",
            "Severity",
            "Current Value",
            "Resource ID",
            "Triggered At UTC",
            "Suggested Remediation Action",
        ]
    )

    if payload.active_alerts:
        for alert in payload.active_alerts:
            writer.writerow(
                [
                    str(alert.rule_id),
                    alert.metric_id,
                    (
                        alert.severity.value
                        if hasattr(alert.severity, "value")
                        else str(alert.severity)
                    ),
                    alert.current_value,
                    alert.resource_id or "fleet-wide",
                    alert.triggered_at.isoformat(),
                    alert.suggested_action,
                ]
            )
    else:
        writer.writerow(["No active alerts reported. All infrastructure operational."])

    return output.getvalue().encode("utf-8")


# ----------------------------------------------------------------------------
# 2. Multi-Tab Excel Export Handler (OpenPyXL)
# ----------------------------------------------------------------------------


def to_excel_bytes(payload: DashboardMetricsPayload) -> bytes:
    """Convert metric dataset into a multi-tab styled Excel workbook.

    Tabs:
      1. Executive Overview
      2. Database Metrics
      3. Cloud & Compute
      4. Storage & IOPS
      5. Processing & Jobs
      6. Token & AI FinOps
      7. Platform SLA
      8. Active Alerts & Runbooks
    """
    wb = openpyxl.Workbook()
    # Remove default sheet
    wb.remove(wb.active)

    # Styles
    navy_fill = PatternFill(start_color="1A73E8", end_color="1A73E8", fill_type="solid")
    dark_header_fill = PatternFill(start_color="202124", end_color="202124", fill_type="solid")
    stripe_fill = PatternFill(start_color="F8F9FA", end_color="F8F9FA", fill_type="solid")
    crit_fill = PatternFill(start_color="FCE8E6", end_color="FCE8E6", fill_type="solid")
    warn_fill = PatternFill(start_color="FEF7E0", end_color="FEF7E0", fill_type="solid")
    healthy_fill = PatternFill(start_color="E6F4EA", end_color="E6F4EA", fill_type="solid")

    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    title_font = Font(name="Calibri", size=15, bold=True, color="1A73E8")
    section_font = Font(name="Calibri", size=12, bold=True, color="202124")
    bold_cell_font = Font(name="Calibri", size=10, bold=True)
    regular_font = Font(name="Calibri", size=10)

    thin_border = Border(
        left=Side(style="thin", color="DADCE0"),
        right=Side(style="thin", color="DADCE0"),
        top=Side(style="thin", color="DADCE0"),
        bottom=Side(style="thin", color="DADCE0"),
    )

    # --- Tab 1: Executive Overview ---
    ws_ov = wb.create_sheet(title="Executive Overview")
    ws_ov.views.sheetView[0].showGridLines = True

    ws_ov.append(["GCP FINOPS & INFRASTRUCTURE OBSERVATORY"])
    ws_ov.cell(1, 1).font = title_font

    ws_ov.append([f"Executive Summary Report · Generated {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')}"])
    ws_ov.cell(2, 1).font = regular_font
    ws_ov.append([])

    # KPI Table
    ws_ov.append(["Environment", payload.filter_params.environment.value])
    ws_ov.append(["Time Period", payload.filter_params.time_period.value])
    ws_ov.append(["Aggregate Platform Health", payload.aggregate_status.value])
    ws_ov.append(["Active Critical/Warning Alerts", len(payload.active_alerts)])
    for line in _monitoring_rows(payload):
        ws_ov.append(line)

    for row_idx in range(4, 8):
        ws_ov.cell(row_idx, 1).font = bold_cell_font
        ws_ov.cell(row_idx, 1).fill = stripe_fill
        ws_ov.cell(row_idx, 2).font = bold_cell_font
        if ws_ov.cell(row_idx, 1).value == "Aggregate Platform Health":
            st = payload.aggregate_status
            ws_ov.cell(row_idx, 2).fill = (
                crit_fill if st == OperationalHealth.CRITICAL else warn_fill if st == OperationalHealth.WARNING else healthy_fill if st == OperationalHealth.HEALTHY else stripe_fill
            )
    ws_ov.append([])

    # All metrics rollup table
    ws_ov.append(["Category", "Metric Name", "Current Value", "Unit", "Status", "Period change", "Source", "Available", "Reason"])
    header_row_ov = ws_ov.max_row
    for col_idx in range(1, 10):
        cell = ws_ov.cell(header_row_ov, col_idx)
        cell.font = header_font
        cell.fill = navy_fill
        cell.alignment = Alignment(horizontal="center", vertical="center")

    all_rows = _extract_metric_rows(payload)
    for idx, r in enumerate(all_rows):
        ws_ov.append([
            r["category"],
            r["metric"],
            r["current_value"],
            r["unit"],
            r["status"],
            r["change_pct"],
            r["source"],
            r["available"],
            r["reason"],
        ])
        curr_row = ws_ov.max_row
        for col_idx in range(1, 10):
            c = ws_ov.cell(curr_row, col_idx)
            c.font = regular_font
            c.border = thin_border
            if idx % 2 == 1:
                c.fill = stripe_fill
            if col_idx == 5:  # Status
                if r["status"] == "CRITICAL":
                    c.fill = crit_fill
                elif r["status"] == "WARNING":
                    c.fill = warn_fill
                elif r["status"] == "HEALTHY":
                    c.fill = healthy_fill

    # --- Category Tabs ---
    category_tabs = [
        ("Database", payload.database),
        ("Cloud & Compute", payload.cloud),
        ("Storage & IOPS", payload.storage),
        ("Processing & Jobs", payload.processing),
        ("Token & AI FinOps", payload.tokens),
        ("Platform SLA", payload.sla),
    ]

    for tab_title, cat_obj in category_tabs:
        ws = wb.create_sheet(title=tab_title)
        ws.views.sheetView[0].showGridLines = True

        ws.append([f"GCP Observatory - {tab_title} Telemetry"])
        ws.cell(1, 1).font = title_font
        ws.append([f"Resource Scope: {cat_obj.resource_id or 'Fleet-wide'} | Status: {summarize_monitoring(cat_obj.operational_readings(), demo=payload.data_source == "demo").health.label}"])
        ws.cell(2, 1).font = bold_cell_font
        ws.append([])

        ws.append(["Metric Name", "Value", "Unit", "Status", "Period change", "Source", "Available", "Reason"])
        cat_hdr_row = ws.max_row
        for col in range(1, 9):
            cell = ws.cell(cat_hdr_row, col)
            cell.font = header_font
            cell.fill = dark_header_fill
            cell.alignment = Alignment(horizontal="center")

        for row in _category_rows(cat_obj, payload.data_source):
            status_str = row["status"]
            ws.append([row["metric"], row["current_value"], row["unit"], status_str,
                       row["change_pct"], row["source"], row["available"], row["reason"]])
            r_num = ws.max_row
            for col in range(1, 9):
                c = ws.cell(r_num, col)
                c.font = regular_font
                c.border = thin_border
                if col == 4:
                    if status_str == "CRITICAL":
                        c.fill = crit_fill
                    elif status_str == "WARNING":
                        c.fill = warn_fill
                    elif status_str == "HEALTHY":
                        c.fill = healthy_fill

    # --- Active Alerts Tab ---
    ws_al = wb.create_sheet(title="Active Alerts")
    ws_al.views.sheetView[0].showGridLines = True
    ws_al.append(["GCP Active Infrastructure Alerts & Prescriptive Runbooks"])
    ws_al.cell(1, 1).font = title_font
    ws_al.append([])

    ws_al.append(["Severity", "Metric ID", "Value", "Resource", "Triggered At (UTC)", "Prescribed Remediation Action"])
    al_hdr_row = ws_al.max_row
    for col in range(1, 7):
        cell = ws_al.cell(al_hdr_row, col)
        cell.font = header_font
        cell.fill = navy_fill
        cell.alignment = Alignment(horizontal="center")

    for alert in payload.active_alerts:
        sev = alert.severity.value if hasattr(alert.severity, "value") else str(alert.severity)
        ws_al.append([
            sev,
            alert.metric_id,
            alert.current_value,
            alert.resource_id or "fleet-wide",
            alert.triggered_at.strftime("%Y-%m-%d %H:%M:%S"),
            alert.suggested_action,
        ])
        curr = ws_al.max_row
        for col in range(1, 7):
            c = ws_al.cell(curr, col)
            c.font = regular_font
            c.border = thin_border
            if col == 1:
                c.fill = crit_fill if sev == "CRITICAL" else warn_fill
                c.font = bold_cell_font

    # Auto-fit columns across all sheets
    for ws_cur in wb.worksheets:
        for col in ws_cur.columns:
            max_len = 0
            col_letter = get_column_letter(col[0].column)
            for cell in col:
                val = str(cell.value or "")
                # Only check length of lines without newlines for title cells
                first_line = val.split("\n")[0]
                if len(first_line) > max_len and len(first_line) < 80:
                    max_len = len(first_line)
            ws_cur.column_dimensions[col_letter].width = max(max_len + 3, 12)

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


# ----------------------------------------------------------------------------
# 3. PDF Summary Layout Handler (ReportLab)
# ----------------------------------------------------------------------------


def to_pdf_bytes(payload: DashboardMetricsPayload) -> bytes:
    return overview_pdf(payload, _monitoring_rows(payload), _extract_metric_rows(payload))


# ----------------------------------------------------------------------------
# Unified Functional Dispatcher
# ----------------------------------------------------------------------------


def export_metrics_report(
    payload: DashboardMetricsPayload,
    format: Union[ExportFormat, str],
) -> Tuple[bytes, str, str]:
    """Unified handler that returns (content_bytes, media_type, filename)."""
    fmt_str = format.value if isinstance(format, ExportFormat) else str(format).lower()
    env_str = payload.filter_params.environment.value.lower()
    period_str = payload.filter_params.time_period.value
    timestamp_str = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M")

    if fmt_str in ("csv", "text/csv"):
        data = to_csv_bytes(payload)
        media_type = "text/csv"
        filename = f"gcp-finops-report-{env_str}-{period_str}-{timestamp_str}.csv"
    elif fmt_str in ("xlsx", "excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"):
        data = to_excel_bytes(payload)
        media_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        filename = f"gcp-finops-report-{env_str}-{period_str}-{timestamp_str}.xlsx"
    elif fmt_str in ("pdf", "application/pdf"):
        data = to_pdf_bytes(payload)
        media_type = "application/pdf"
        filename = f"gcp-finops-report-{env_str}-{period_str}-{timestamp_str}.pdf"
    else:
        raise ValueError(f"Unsupported export format '{format}'. Supported formats: csv, xlsx, pdf.")

    return data, media_type, filename
