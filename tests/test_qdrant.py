import asyncio

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from main import app
from schemas import Environment
from services.qdrant_service import get_collections


@pytest.mark.parametrize("size", [0, 2])
def test_collection_count(monkeypatch, size):
    monkeypatch.setenv("QDRANT_URL_DEV", "https://qdrant.test")
    monkeypatch.setenv("QDRANT_API_KEY_DEV", "test-key")
    def read(request):
        assert str(request.url) == "https://qdrant.test/collections"
        assert request.headers["api-key"] == "test-key"
        return httpx.Response(200, json={"result": {"collections": [{"name": str(i)} for i in range(size)]}})
    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(read), **kw))
    assert asyncio.run(get_collections(Environment.DEV)).collections == size


def test_missing_dev_does_not_read_production(monkeypatch):
    monkeypatch.delenv("QDRANT_URL_DEV", raising=False)
    monkeypatch.setenv("QDRANT_URL", "https://prod.test")
    with pytest.raises(HTTPException) as error:
        asyncio.run(get_collections(Environment.DEV))
    assert error.value.status_code == 503


def test_qdrant_routes_return_only_collection_metrics(monkeypatch):
    monkeypatch.setenv("QDRANT_URL_STAGING", "https://qdrant.test")
    monkeypatch.setenv("QDRANT_API_KEY_STAGING", "test-key")

    def read(request):
        assert request.method == "GET"
        assert request.headers["api-key"] == "test-key"
        if request.url.path == "/collections":
            return httpx.Response(200, json={"result": {"collections": [{"name": "minha coleção"}]}})
        assert request.url.raw_path == b"/collections/minha%20cole%C3%A7%C3%A3o"
        return httpx.Response(200, json={"result": {
            "status": "yellow", "optimizer_status": "ok", "points_count": 30,
            "indexed_vectors_count": 0,
            "config": {"private": "not forwarded", "params": {
                "shard_number": 2, "replication_factor": 1,
                "vectors": {"text": {"size": 384, "distance": "Cosine", "private": "not forwarded"}},
                "sparse_vectors": {},
            }},
            "payload_schema": {"private_field": {"data_type": "keyword"}},
        }})

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(read), **kw))
    api = TestClient(app)
    headers = {"Authorization": "Bearer test-viewer"}
    path = "/api/v1/qdrant/metrics"
    assert api.get(path + "/collection").status_code == 401
    summary = api.get(path, params={"env": "STAGING"}, headers=headers).json()
    assert summary["technical_source"] == "qdrant"
    assert summary["collections"] == 1
    assert summary["collection_names"] == ["minha coleção"]
    assert summary["observed_at"].endswith("Z")

    response = api.get(path + "/collection", params={"env": "STAGING", "name": "minha coleção"}, headers=headers)
    assert response.status_code == 200
    detail = response.json()
    assert detail.pop("observed_at").endswith("Z")
    assert detail == {
        "technical_source": "qdrant",
        "name": "minha coleção", "status": "yellow", "optimizer_status": "ok",
        "points_count": 30, "indexed_vectors_count": 0, "segments_count": None,
        "shard_number": 2, "replication_factor": 1, "indexed_payload_fields": 1,
        "dense_vectors": [{"name": "text", "size": 384, "distance": "Cosine"}],
        "sparse_vector_count": 0,
    }
    assert api.get(path + "/collection", params={"name": "../metrics"}, headers=headers).status_code == 422


def test_qdrant_performance_uses_matching_rest_histograms(monkeypatch):
    monkeypatch.setenv("QDRANT_URL_DEV", "https://qdrant.test")
    monkeypatch.setenv("QDRANT_API_KEY_DEV", "test-key")
    response = """
rest_responses_duration_seconds_count{method="POST",endpoint="/collections/{name}/points/query",status="200"} 3
rest_responses_duration_seconds_sum{status="200",endpoint="/collections/{name}/points/query",method="POST"} 0.06
rest_responses_duration_seconds_count{endpoint="/collections/{name}/points/search",status="500"} 1
rest_responses_duration_seconds_sum{endpoint="/collections/{name}/points/search",status="500"} 0.14
rest_responses_duration_seconds_count{endpoint="/collections",status="200"} 400
rest_responses_duration_seconds_sum{endpoint="/collections",status="200"} 300
rest_responses_duration_seconds_count{endpoint="/collections/{name}/points/query",collection="private"} 100
rest_responses_duration_seconds_sum{endpoint="/collections/{name}/points/query",collection="private"} 30
"""

    def read(request):
        assert request.url.path == "/metrics"
        assert request.headers["api-key"] == "test-key"
        return httpx.Response(200, text=response)

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(read), **kw))
    api = TestClient(app)
    path = "/api/v1/qdrant/metrics/performance?env=DEV"
    assert api.get(path).status_code == 401
    result = api.get(path, headers={"Authorization": "Bearer test-viewer"})
    assert result.status_code == 200
    sample = result.json()
    assert sample["technical_source"] == "qdrant"
    assert sample["responses"] == 4
    assert sample["average_latency_ms"] == pytest.approx(50)
    assert sample["observed_at"].endswith("Z")
    assert "private" not in result.text
