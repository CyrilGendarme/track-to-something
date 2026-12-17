"""Tests for the local analysis API server (HTTP + WebSocket)."""

from __future__ import annotations

import asyncio
import json

import aiohttp
import pytest

from src.analysis.bpm_detectors import BPMEstimate
from src.analysis.tiers.features import FastFeatures
from src.api import AnalysisAPIServer
from src.engine import FeatureCache


TOKEN = "test-token"
AUTH = {"Authorization": f"Bearer {TOKEN}"}


@pytest.fixture
def api_server():
    cache = FeatureCache()
    server = AnalysisAPIServer(cache, host="127.0.0.1", port=18768, token=TOKEN)
    server.start()
    yield server, cache
    server.stop()


def _run(coro):
    return asyncio.new_event_loop().run_until_complete(coro)


def test_health_endpoint(api_server) -> None:
    server, _ = api_server

    async def check():
        async with aiohttp.ClientSession(headers=AUTH) as session:
            async with session.get(f"http://127.0.0.1:{server.port}/health") as resp:
                assert resp.status == 200
                assert await resp.json() == {"status": "ok"}

    _run(check())


def test_features_endpoint_reflects_cache(api_server) -> None:
    server, cache = api_server
    fast = FastFeatures(
        timestamp_s=1.0,
        onset_detected=True,
        onset_strength=0.9,
        is_percussive_peak=True,
        percussive_peak_strength=0.5,
        raw_energy=0.3,
    )
    cache.update(fast=fast)

    async def check():
        async with aiohttp.ClientSession(headers=AUTH) as session:
            async with session.get(f"http://127.0.0.1:{server.port}/features") as resp:
                data = await resp.json()
                assert data["fast"]["onset_strength"] == pytest.approx(0.9)
                assert data["medium"] is None
                assert data["slow"] is None

            async with session.get(f"http://127.0.0.1:{server.port}/features/fast") as resp:
                data = await resp.json()
                assert data["raw_energy"] == pytest.approx(0.3)

    _run(check())


def test_bpm_endpoint_reflects_estimates(api_server) -> None:
    server, cache = api_server
    cache.update_bpm_estimates({
        "librosa_beat_track": BPMEstimate(method="librosa_beat_track", bpm=128.0, confidence=0.97),
    })

    async def check():
        async with aiohttp.ClientSession(headers=AUTH) as session:
            async with session.get(f"http://127.0.0.1:{server.port}/features/bpm") as resp:
                data = await resp.json()
                assert data["estimates"]["librosa_beat_track"]["bpm"] == pytest.approx(128.0)
                assert data["consensus"]["bpm"] == pytest.approx(128.0)

    _run(check())


def test_websocket_pushes_snapshot(api_server) -> None:
    server, cache = api_server
    cache.update_bpm_estimates({
        "librosa_beat_track": BPMEstimate(method="librosa_beat_track", bpm=140.0, confidence=0.99),
    })

    async def check():
        async with aiohttp.ClientSession(headers=AUTH) as session:
            async with session.ws_connect(f"http://127.0.0.1:{server.port}/ws") as ws:
                msg = await asyncio.wait_for(ws.receive(), timeout=2.0)
                payload = json.loads(msg.data)
                assert payload["bpm_consensus"]["bpm"] == pytest.approx(140.0)

    _run(check())


def test_data_endpoints_need_the_token(api_server) -> None:
    server, _ = api_server
    base = f"http://127.0.0.1:{server.port}"

    async def check():
        async with aiohttp.ClientSession() as session:
            async with session.get(f"{base}/health") as resp:
                assert resp.status == 200  # Liveness stays public
            async with session.get(f"{base}/features") as resp:
                assert resp.status == 401
            async with session.get(f"{base}/features", headers={"Authorization": "Bearer wrong"}) as resp:
                assert resp.status == 401
            async with session.get(f"{base}/features?token={TOKEN}") as resp:
                assert resp.status == 200
            with pytest.raises(aiohttp.WSServerHandshakeError):
                await session.ws_connect(f"{base}/ws")
            async with session.ws_connect(f"{base}/ws?token={TOKEN}") as ws:
                assert not ws.closed

    _run(check())


def test_auth_failures_are_rate_limited(api_server) -> None:
    server, _ = api_server
    base = f"http://127.0.0.1:{server.port}"

    async def check():
        async with aiohttp.ClientSession() as session:
            for _ in range(server.access.max_auth_failures):
                async with session.get(f"{base}/features?token=guess") as resp:
                    assert resp.status == 401
            # Even the right token is refused for a minute after too many failures
            async with session.get(f"{base}/features", headers=AUTH) as resp:
                assert resp.status == 429

    _run(check())


def test_requests_are_rate_limited(api_server) -> None:
    server, _ = api_server
    server.access.burst = 5
    server.access.rate_per_s = 0.001
    base = f"http://127.0.0.1:{server.port}"

    async def check():
        async with aiohttp.ClientSession(headers=AUTH) as session:
            statuses = []
            for _ in range(8):
                async with session.get(f"{base}/health") as resp:
                    statuses.append(resp.status)
            assert statuses.count(200) <= 5 + 1  # Bucket created full at the first request
            assert statuses[-1] == 429

    _run(check())


def test_websockets_per_ip_are_capped(api_server) -> None:
    server, _ = api_server
    server.access.max_websockets = 2
    base = f"http://127.0.0.1:{server.port}"

    async def check():
        async with aiohttp.ClientSession(headers=AUTH) as session:
            first = await session.ws_connect(f"{base}/ws")
            second = await session.ws_connect(f"{base}/ws")
            with pytest.raises(aiohttp.WSServerHandshakeError) as refused:
                await session.ws_connect(f"{base}/ws")
            assert refused.value.status == 429
            await first.close()
            await second.close()

    _run(check())


def test_token_file_is_created_once(tmp_path, monkeypatch) -> None:
    from src.api.security import load_or_create_token

    monkeypatch.delenv("MOSHPRO_API_TOKEN", raising=False)
    path = tmp_path / "popuri" / "analysis-api-token"
    token = load_or_create_token(path)
    assert len(token) >= 32
    assert load_or_create_token(path) == token
    monkeypatch.setenv("MOSHPRO_API_TOKEN", "from-env")
    assert load_or_create_token(path) == "from-env"
