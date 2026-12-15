"""Financial readings require a billing source; operational SDKs cannot supply it."""
import asyncio
from unittest.mock import Mock

import pytest

from schemas import DashboardFilterParams, Environment
from services.gcp_service import CachedGCPMetricsService
from services.metric_registry import METRIC_DEFINITIONS


@pytest.mark.parametrize('metric_id', ['cloud.estimated_cost_usd', 'tokens.cost_per_model'])
@pytest.mark.parametrize('environment', list(Environment))
def test_missing_billing_is_unavailable_without_external_calls(metric_id, environment):
    cache = Mock()
    service = CachedGCPMetricsService('configured-project', cache)
    client_factory = Mock(side_effect=AssertionError('No operational query may estimate billing'))
    service._client_for_project = client_factory
    definition = METRIC_DEFINITIONS[metric_id]
    reading = asyncio.run(service.get_reading_for_definition(
        definition, DashboardFilterParams(environment=environment, period='24h'),
        'configured-project', environment,
    ))
    assert definition.requires_billing
    assert definition.gcp_metric_types == []
    assert not reading.available
    assert reading.source == 'unavailable'
    assert reading.unit == 'USD'
    assert reading.technical_source == "gcp"
    assert reading.model_dump(mode="json")["cost"] == {"currency": "USD", "amount": None}
    assert 'não configurada' in reading.reason
    assert 'não implementada' in reading.reason
    assert not reading.time_series
    assert not reading.timestamps
    assert not reading.resources
    client_factory.assert_not_called()
    assert not cache.mock_calls


def test_unavailable_cost_is_distinct_from_measured_zero_in_exports():
    import csv
    import io
    from openpyxl import load_workbook
    from services.export_service import export_metrics_report
    from services.metrics_store import metrics_store

    payload = metrics_store.get_overview_payload()
    payload.data_source = "gcp"
    cost = payload.cloud.estimated_cost_usd
    cost.current_value = 0
    cost.source = "unavailable"
    csv_bytes = export_metrics_report(payload, "csv")[0]
    rows = csv.reader(io.StringIO(csv_bytes.decode("utf-8-sig")))
    row = next(row for row in rows if "Estimated Cost Usd" in row)
    assert row[3] == "Indisponível" and row[5:7] == ["N/A", "N/A"]
    workbook = load_workbook(io.BytesIO(export_metrics_report(payload, "xlsx")[0]))
    for sheet, column in [("Executive Overview", 2), ("Cloud & Compute", 1)]:
        row = next(row for row in workbook[sheet].values if "Estimated Cost Usd" in row)
        assert row[column] == "Indisponível"
    cost.source = "gcp"
    cost.available = True
    rows = csv.reader(io.StringIO(export_metrics_report(payload, "csv")[0].decode("utf-8-sig")))
    assert float(next(row for row in rows if "Estimated Cost Usd" in row)[3]) == 0


def test_cost_contract_keeps_currency_zero_and_technical_origin():
    from schemas import MetricReading

    reading = MetricReading(technical_source="internal-server", source="cache", current_value=0, unit="BRL")
    data = reading.model_dump(mode="json")
    assert data["technical_source"] == "internal-server"
    assert data["source"] == "cache"
    assert data["cost"] == {"currency": "BRL", "amount": 0}
    reading.source = "estimated"
    assert reading.cost.amount is None
    reading.reason = "2 kWh × R$ 0,50"
    reading.current_value = 1
    assert reading.cost.amount == 1
    reading.available = False
    assert reading.cost.amount is None
    assert MetricReading(current_value=0, unit="ms").cost is None


def test_technical_source_cannot_replace_provenance():
    from pydantic import ValidationError
    from schemas import MetricReading

    with pytest.raises(ValidationError):
        MetricReading(current_value=0, unit="USD", source="aws")
    with pytest.raises(ValidationError):
        MetricReading(current_value=0, unit="BRL", technical_source="internal-server")
