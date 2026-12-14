"""Current collection metrics from the configured Qdrant REST API."""
import math
import os
import re
from datetime import datetime, timezone
from urllib.parse import quote

import httpx
from fastapi import HTTPException

from schemas import Environment, QdrantCollectionMetrics, QdrantCollections, QdrantPerformance


async def _get_response(env: Environment, path: str) -> httpx.Response:
    suffix = "" if env == Environment.PROD else "_" + env.value
    url = os.getenv("QDRANT_URL" + suffix, "").strip()
    if not url:
        raise HTTPException(503, "Qdrant não configurado neste ambiente.")
    key = os.getenv("QDRANT_API_KEY" + suffix)
    try:
        async with httpx.AsyncClient(timeout=5) as client:
            response = await client.get(url.rstrip("/") + path, headers={"api-key": key} if key else {})
            if response.status_code in (401, 403):
                raise HTTPException(403, "Qdrant recusou a credencial de leitura.")
            response.raise_for_status()
            return response
    except (httpx.HTTPError, httpx.InvalidURL) as exc:
        raise HTTPException(502, "Não foi possível coletar métricas do Qdrant.") from exc


async def _get_result(env: Environment, path: str) -> dict:
    response = await _get_response(env, path)
    try:
        result = response.json()["result"]
        if not isinstance(result, dict):
            raise ValueError("Invalid Qdrant result")
        return result
    except (ValueError, KeyError, TypeError) as exc:
        raise HTTPException(502, "Não foi possível coletar métricas do Qdrant.") from exc


async def get_collections(env: Environment) -> QdrantCollections:
    result = await _get_result(env, "/collections")
    collections = result.get("collections")
    if not isinstance(collections, list) or not all(
        isinstance(item, dict) and isinstance(item.get("name"), str) for item in collections
    ):
        raise HTTPException(502, "O Qdrant retornou uma lista de coleções inválida.")
    return QdrantCollections(
        collections=len(collections),
        collection_names=sorted(item["name"] for item in collections),
        observed_at=datetime.now(timezone.utc),
    )


def _dense_vector_profiles(vectors):
    if not isinstance(vectors, dict):
        return None
    candidates = [(None, vectors)] if isinstance(vectors.get("size"), int) else sorted(vectors.items())
    return [
        {"name": name, "size": config["size"], "distance": config["distance"]}
        for name, config in candidates
        if isinstance(config, dict)
        and type(config.get("size")) is int and config["size"] > 0
        and isinstance(config.get("distance"), str)
    ] or (None if vectors else [])


async def get_collection_metrics(env: Environment, name: str) -> QdrantCollectionMetrics:
    if name in ("", ".", "..") or "/" in name or "\\" in name:
        raise HTTPException(422, "Nome de coleção inválido.")
    result = await _get_result(env, f"/collections/{quote(name, safe='')}")
    optimizer_status = result.get("optimizer_status")
    if isinstance(optimizer_status, dict):
        optimizer_status = "error" if "error" in optimizer_status else None
    config = result.get("config")
    params = config.get("params") if isinstance(config, dict) else None
    params = params if isinstance(params, dict) else {}
    payload_schema = result.get("payload_schema")
    sparse_vectors = params.get("sparse_vectors")
    try:
        return QdrantCollectionMetrics(
            name=name,
            observed_at=datetime.now(timezone.utc),
            status=result.get("status"),
            optimizer_status=optimizer_status,
            points_count=result.get("points_count"),
            indexed_vectors_count=result.get("indexed_vectors_count"),
            segments_count=result.get("segments_count"),
            shard_number=params.get("shard_number"),
            replication_factor=params.get("replication_factor"),
            indexed_payload_fields=len(payload_schema) if isinstance(payload_schema, dict) else None,
            dense_vectors=_dense_vector_profiles(params.get("vectors")),
            sparse_vector_count=len(sparse_vectors) if isinstance(sparse_vectors, dict) else None,
        )
    except ValueError as exc:
        raise HTTPException(502, "O Qdrant retornou métricas inválidas para a coleção.") from exc

_REST_HISTOGRAM = re.compile(r'rest_responses_duration_seconds_(count|sum)\{(.+)\}\s+(\S+)(?:\s+\d+)?')
_LABEL = re.compile(r'(\w+)="((?:[^"\\]|\\.)*)"')
_QUERY_ENDPOINTS = {"/collections/{name}/points/search", "/collections/{name}/points/query"}


async def get_performance(env: Environment) -> QdrantPerformance:
    response = await _get_response(env, "/metrics")
    samples: dict[tuple[tuple[str, str], ...], dict[str, float]] = {}
    for line in response.text.splitlines():
        match = _REST_HISTOGRAM.fullmatch(line.strip())
        if not match:
            continue
        kind, raw_labels, raw_value = match.groups()
        labels = dict(_LABEL.findall(raw_labels))
        if labels.get("endpoint") not in _QUERY_ENDPOINTS or labels.get("collection"):
            continue
        try:
            value = float(raw_value)
        except ValueError:
            continue
        if not math.isfinite(value) or value < 0 or (kind == "count" and not value.is_integer()):
            continue
        samples.setdefault(tuple(sorted(labels.items())), {})[kind] = value

    if not samples or any(set(pair) != {"count", "sum"} for pair in samples.values()):
        raise HTTPException(503, "O Qdrant ainda não publicou contadores completos de buscas e consultas REST.")
    responses = sum(int(pair["count"]) for pair in samples.values())
    seconds = sum(pair["sum"] for pair in samples.values())
    return QdrantPerformance(
        observed_at=datetime.now(timezone.utc),
        responses=responses,
        average_latency_ms=round(seconds / responses * 1000, 4) if responses else None,
    )
