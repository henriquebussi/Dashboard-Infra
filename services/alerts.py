"""Evaluate persisted rules against available telemetry."""
from typing import List

from schemas import (AlertRule, AlertSeverity, CloudMetrics, DatabaseMetrics,
                     MetricReading, MetricStatus, ProcessingMetrics, SlaMetrics,
                     StorageMetrics, TokenUsageMetrics)
from services.governance import thresholds


def evaluate_local_alerts(
    database: DatabaseMetrics,
    cloud: CloudMetrics,
    storage: StorageMetrics,
    processing: ProcessingMetrics,
    tokens: TokenUsageMetrics,
    sla: SlaMetrics,
) -> List[AlertRule]:
    """Evaluate threshold configurations locally on server-side real readings.

    Zero calls to GCP Alerting APIs.
    """
    active_alerts: List[AlertRule] = []

    sections = {"database": database, "cloud": cloud, "storage": storage,
                "processing": processing, "tokens": tokens, "sla": sla}
    actions = {
        "database.cpu_io_percent": ("database.cpu-io", "Revise no Query Insights as consultas com maior consumo de CPU. Confira o plano de execução antes de redimensionar a instância."),
        "database.active_connections": ("database.connections", "Compare as conexões abertas com o limite da instância e revise o tamanho do pool de conexões da aplicação."),
        "database.locks": ("database.locks", "Identifique as transações que mantêm bloqueios de linha e revise sua duração."),
        "database.slow_queries_count": ("database.slow-queries", "Abra as consultas lentas e confira o plano de execução e os índices das consultas recorrentes."),
        "database.avg_response_time_ms": ("database.response-time", "Compare a latência no Query Insights com o volume de consultas e examine as consultas mais lentas."),
        "database.replication_lag_seconds": ("database.replication", "Verifique a carga da réplica e se há transações longas atrasando a aplicação das alterações."),
        "cloud.cpu_percent": ("cloud.cpu", "Investigue processos com consumo elevado de CPU e avalie se o grupo de instâncias do Compute Engine precisa de mais capacidade."),
        "cloud.uptime_percent": ("cloud.uptime", "Verifique se houve reinicializações de VMs ou incidentes de disponibilidade na zona."),
        "storage.bucket_volume_usage_percent": ("storage.buckets", "Aplique regras de ciclo de vida ou mova objetos pouco acessados para as classes Nearline ou Coldline."),
        "processing.failure_counts": ("processing.failures", "Revise os registros de erro das tarefas do BigQuery e verifique a sintaxe das consultas e o uso das cotas."),
        "tokens.error_rate_percent": ("tokens.error-rate", "Confira a latência das chamadas aos modelos do Vertex AI e os limites das cotas."),
        "sla.availability_percent": ("sla.availability", "Inicie a triagem do incidente de alta gravidade na plataforma."),
    }
    for name, config in thresholds().items():
        category, _, field = name.partition(".")
        reading = getattr(sections.get(category), field, None)
        if not isinstance(reading, MetricReading) or not reading.available or reading.source not in ("gcp", "cache"):
            continue
        metric_id, action = actions.get(name, (name, "Verifique a métrica e os recursos afetados."))
        evaluated_status = config.evaluate(reading.current_value)
        reading.status = evaluated_status
        if evaluated_status != MetricStatus.HEALTHY:
            sev = AlertSeverity.CRITICAL if evaluated_status == MetricStatus.CRITICAL else AlertSeverity.WARNING
            active_alerts.append(
                AlertRule(
                    metric_id=metric_id,
                    current_value=reading.current_value,
                    severity=sev,
                    suggested_action=action,
                )
            )

    return active_alerts
