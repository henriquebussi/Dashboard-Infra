"""Shared A4 layout for dashboard and scheduled PDF exports."""
from datetime import datetime, timezone
from decimal import Decimal
from io import BytesIO
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.graphics.shapes import Circle, Drawing, Line, PolyLine
from reportlab.lib.colors import HexColor
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import CondPageBreak, KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

GREEN = "#176347"
INK = "#17342B"
MUTED = "#486357"
PALE = "#EAF4EF"
RULE = "#D7E5DD"
WIDTH = A4[0] - 84
LOGO = Path(__file__).resolve().parents[1] / "public" / "CCDSB100.jpg"
SOURCES = {"demo": "Simulado", "mock": "Simulado", "gcp": "GCP", "cache": "Cache",
           "unavailable": "Indisponível", "estimated": "Estimado", "api": "API"}
UNITS = {"queries/sec": "consultas/s", "jobs/h": "tarefas/h", "count": "", "requests": "requisições"}
STATUS = {"HEALTHY": ("Normal", GREEN), "WARNING": ("Atenção", "#945300"),
          "CRITICAL": ("Crítico", "#A42826"), "N/A": ("—", MUTED)}


def text(value, size=9, color=INK, bold=False, right=False):
    style = ParagraphStyle("body", fontName="Helvetica-Bold" if bold else "Helvetica",
                           fontSize=size, leading=size * 1.27, textColor=HexColor(color),
                           alignment=TA_RIGHT if right else 0)
    return Paragraph(escape(str(value)), style)


def heading(label):
    title = text(label, 13, GREEN, True)
    title.spaceBefore = 10
    title.spaceAfter = 4
    return title


def number(value):
    if not isinstance(value, (int, float)):
        return value
    formatted = format(Decimal(str(value)), ",f")
    if "." in formatted:
        formatted = formatted.rstrip("0").rstrip(".")
    return formatted.translate(str.maketrans(",.", ".,"))


def timestamp(label):
    try:
        instant = datetime.fromisoformat(label)
    except ValueError:
        return label
    if instant.tzinfo is None:
        return label
    return instant.astimezone(timezone.utc).strftime("%d/%m/%Y %H:%M:%S UTC")


def document(title, elements):
    buffer = BytesIO()
    issued = datetime.now(timezone.utc).strftime("%d/%m/%Y   %H:%M UTC")

    def frame(canvas, doc):
        canvas.saveState()
        canvas.setFillColor(HexColor(GREEN))
        canvas.rect(0, A4[1] - 5, A4[0], 5, fill=1, stroke=0)
        if LOGO.is_file():
            canvas.drawImage(str(LOGO), 42, 785, 32, 32)
        canvas.setFont("Helvetica-Bold", 11)
        canvas.drawString(80, 798, "CCD-SB100")
        canvas.setFont("Helvetica", 9)
        canvas.setFillColor(HexColor(MUTED))
        canvas.drawRightString(A4[0] - 42, 798, "Monitoramento de infraestrutura")
        canvas.setStrokeColor(HexColor(RULE))
        for y in (776, 46):
            canvas.line(42, y, A4[0] - 42, y)
        canvas.setFont("Helvetica", 8)
        canvas.drawString(42, 29, f"Emitido em {issued}")
        canvas.drawRightString(A4[0] - 42, 29, f"Página {doc.page}")
        canvas.restoreState()

    doc = SimpleDocTemplate(buffer, pagesize=A4, title=title, author="CCD-SB100",
                            leftMargin=36, rightMargin=36, topMargin=76, bottomMargin=51)
    doc.build([text(title, 22, INK, True), Spacer(1, 5), *elements],
              onFirstPage=frame, onLaterPages=frame)
    return buffer.getvalue()


def grid(rows, widths, header=False):
    table = Table(rows, colWidths=widths, repeatRows=int(header), hAlign="LEFT")
    styles = [
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("ROWBACKGROUNDS", (0, 0), (-1, -1), [HexColor("#F4F8F6"), HexColor("#FFFFFF")]),
        ("LINEBELOW", (0, -1), (-1, -1), .6, HexColor(RULE)),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]
    if header:
        styles.append(("BACKGROUND", (0, 0), (-1, 0), HexColor(GREEN)))
    table.setStyle(TableStyle(styles))
    return table


def trend(points, height):
    low = min(p.value for p in points)
    high = max(p.value for p in points)
    chart = Drawing(WIDTH, height)
    for y in (4, height / 2, height - 4):
        chart.add(Line(0, y, WIDTH, y, strokeColor=HexColor(RULE), strokeWidth=.6))
    coords = []
    for index, point in enumerate(points):
        x = 3 + (WIDTH - 6) * index / (len(points) - 1)
        y = 4 + (height - 8) * (point.value - low) / (high - low) if high != low else height / 2
        coords.extend([x, y])
    chart.add(PolyLine(coords, strokeColor=HexColor(GREEN), strokeWidth=1.5))
    chart.add(Circle(*coords[-2:], 2.5, fillColor=HexColor(GREEN), strokeColor=None))
    return chart


def snapshot_pdf(snapshot):
    elements = [text(snapshot.scope, 10, MUTED), Spacer(1, 12)]
    single = len(snapshot.statistics) == 1
    for stat in snapshot.statistics:
        unit = UNITS.get(stat.unit, stat.unit)
        source = SOURCES.get(stat.source, stat.source)
        title = stat.name + (f"  ({unit})" if unit else "")
        if single and stat.name == snapshot.title:
            title = f"Unidade · {unit}" if unit else "Valor atual"
        line = grid([[text(title, 11, INK, True), text(stat.value, 12, GREEN, True, True),
                      text(source, 9, MUTED, right=True)]], [WIDTH - 219, 129, 90])
        line.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), HexColor(PALE))]))
        block = [line]
        if stat.context:
            block.extend([Spacer(1, 4), text(stat.context, 8, MUTED)])
        if stat.points:
            values = [p.value for p in stat.points]
            if len(values) > 1:
                block.extend([Spacer(1, 7), trend(stat.points, 118 if single else 40)])
            first, last = timestamp(stat.points[0].label), timestamp(stat.points[-1].label)
            interval = first if first == last else f"{first} a {last}"
            measures = (f"{len(values)} amostras   ·   Mín. {number(min(values))}   ·   Máx. {number(max(values))}"
                        if len(values) > 1 else f"1 amostra   ·   {number(values[0])}")
            block.extend([Spacer(1, 4), text(f"{interval}    |    {measures}", 8, MUTED)])
        elif not stat.value:
            block.extend([Spacer(1, 4), text("Sem amostras no período.", 9, MUTED)])
        block.append(Spacer(1, 12))
        elements.append(KeepTogether(block))
    if any(stat.points for stat in snapshot.statistics):
        elements.append(text("A série completa está disponível nas exportações CSV e XLSX.", 8, MUTED))
    return document(snapshot.title, elements)


AREAS = {"Database": "Cloud SQL", "Cloud & Compute": "Nuvem", "Storage & IOPS": "Armazenamento",
         "Batch Processing": "Processamento", "Token Usage & AI": "Tokens", "Platform SLA": "Geral / SLA"}
LABELS = {
    "qps": "Consultas por segundo", "active_connections": "Conexões ativas", "locks": "Bloqueios",
    "slow_queries_count": "Consultas lentas", "avg_response_time_ms": "Tempo médio de resposta",
    "cpu_io_percent": "Utilização de CPU", "replication_lag_seconds": "Atraso de replicação",
    "cpu_percent": "CPU", "memory_percent": "Memória", "disk_percent": "Disco",
    "estimated_cost_usd": "Custo de infraestrutura", "uptime_percent": "Disponibilidade das VMs",
    "total_usage": "Volume armazenado", "bucket_volume_usage_percent": "Ocupação dos buckets",
    "iops": "Operações de entrada e saída", "read_write_throughput_mb_s": "Vazão de leitura e escrita",
    "latency_ms": "Latência", "queued_jobs": "Tarefas na fila", "running_jobs": "Tarefas em execução",
    "avg_processing_time_seconds": "Tempo médio de processamento", "failure_counts": "Falhas",
    "daily_token_count": "Tokens por dia", "weekly_token_count": "Tokens por semana",
    "cost_per_model": "Custo por modelo", "error_rate_percent": "Taxa de erro",
    "rate_limit_breaches": "Limites excedidos", "availability_percent": "Disponibilidade",
    "error_counts_4xx_5xx": "Erros HTTP 4xx e 5xx", "peak_usage_percent": "Pico de utilização",
    "growth_trend_percent": "Crescimento do tráfego",
}


ALERT_FIELDS = {
    "database.cpu-io": "cpu_io_percent", "database.connections": "active_connections",
    "database.slow-queries": "slow_queries_count", "database.response-time": "avg_response_time_ms",
    "database.replication": "replication_lag_seconds", "cloud.cpu": "cpu_percent",
    "cloud.uptime": "uptime_percent", "storage.buckets": "bucket_volume_usage_percent",
    "processing.failures": "failure_counts", "tokens.error-rate": "error_rate_percent",
    "sla.availability": "availability_percent",
}


def overview_pdf(payload, monitoring, metrics):
    filters = payload.filter_params
    environment = {"PROD": "Produção", "STAGING": "Homologação", "DEV": "Desenvolvimento"}[filters.environment.value]
    period = {"1h": "1 hora", "24h": "24 horas", "7d": "7 dias", "30d": "30 dias"}.get(filters.time_period.value)
    if filters.start_time and filters.end_time:
        period = f"{timestamp(filters.start_time.isoformat())} a {timestamp(filters.end_time.isoformat())}"
    scope = [environment, period, filters.service, filters.resource_id]
    if payload.environment_scope == "single-project":
        scope.append("Projeto único")
    elements = [text("   ·   ".join(filter(None, scope)), 10, MUTED), Spacer(1, 13)]
    summary = dict(monitoring)
    highlights = [(key, summary[key]) for key in ("Saúde operacional", "Cobertura operacional", "Coleta do resumo")]
    tiles = [[text(key, 8, MUTED) for key, _ in highlights],
             [text(value, 11, INK, True) for _, value in highlights]]
    banner = grid(tiles, [WIDTH / 3] * 3)
    banner.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), HexColor(PALE)),
                                ("BOTTOMPADDING", (0, 0), (-1, 0), 0)]))
    elements.extend([banner, Spacer(1, 6),
                     text("    ·    ".join(f"{label}: {value}" for label, value in monitoring[3:]), 8, MUTED)])
    if payload.active_alerts:
        elements.append(heading(f"Alertas ativos  ·  {len(payload.active_alerts)}"))
        alerts = []
        for alert in sorted(payload.active_alerts, key=lambda item: item.severity.value):
            label, color = STATUS[alert.severity.value]
            field = ALERT_FIELDS.get(alert.metric_id, alert.metric_id.split(".")[-1])
            target = LABELS.get(field, alert.metric_id)
            unit = next((row["unit"] for row in metrics if row["metric_id"].endswith("." + field)), "")
            unit = UNITS.get(unit, unit)
            target += f" · {number(alert.current_value)}"
            if unit:
                target += unit if unit == "%" else f" {unit}"
            if alert.resource_id:
                target += f" · {alert.resource_id}"
            alerts.append([text(label, 9, color, True), text(target, 9, INK, True),
                           text(alert.suggested_action, 8.5)])
        elements.append(grid(alerts, [60, 134, WIDTH - 194]))
    elif payload.summarize_monitoring().observed:
        elements.extend([Spacer(1, 8), text("Nenhum alerta ativo nas leituras disponíveis.", 9, GREEN)])
    else:
        elements.extend([Spacer(1, 8), text("Sem cobertura para avaliar alertas.", 9, MUTED)])
    elements.extend([CondPageBreak(90), heading("Indicadores por área")])
    rows = [[text(title, 8, "#FFFFFF", True, index in (2, 3)) for index, title in enumerate(
        ("Área", "Indicador", "Valor", "Variação", "Estado", "Origem"))]]
    for metric in metrics:
        field = metric["metric_id"].split(".")[-1]
        name = LABELS.get(field, metric["metric"])
        if payload.data_source != "demo" and field in ("avg_processing_time_seconds", "failure_counts", "peak_usage_percent"):
            name = metric["metric"]
        label, color = STATUS.get(metric["status"], STATUS["N/A"])
        value = number(metric["current_value"])
        unit = UNITS.get(metric["unit"], metric["unit"])
        if metric["available"] == "Sim" and unit:
            value = f"{value}{'' if unit == '%' else ' '}{unit}"
        source = SOURCES.get(metric["source"], metric["source"])
        details = [text(name, 8.5)]
        if metric["reason"]:
            details.append(text(metric["reason"], 7.5, MUTED))
        rows.append([text(AREAS[metric["category"]], 8, MUTED), details, text(value, 8.5, INK, True, True),
                     text(metric["change_pct"].replace("N/A", "—").replace(".", ","), 8, MUTED, right=True),
                     text(label, 8, color, True), text(source, 8, MUTED)])
    table = grid(rows, [80, WIDTH - 340, 87, 52, 55, 66], header=True)
    padding = 1 if not any(row["reason"] for row in metrics) else 2.5
    table.setStyle(TableStyle([("TOPPADDING", (0, 1), (-1, -1), padding),
                               ("BOTTOMPADDING", (0, 1), (-1, -1), padding)]))
    elements.append(table)
    return document("Relatório de infraestrutura", elements)
