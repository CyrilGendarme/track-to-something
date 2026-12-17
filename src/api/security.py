"""Access control for the local analysis API: token authentication and rate limiting.

Same approach as flask-react-template (auth required by default, per client IP rate
limits answered with 429), sized for a local server:

- Token: every endpoint except ``/health`` needs the API token, sent as
  ``Authorization: Bearer <token>`` or, for clients that cannot set headers (browser
  WebSocket, OBS browser sources), as ``?token=<token>``. The token comes from the
  ``MOSHPRO_API_TOKEN`` environment variable, otherwise from the token file
  (``~/.popuri/analysis-api-token``), created with a random token on first start. Other
  Popuri apps on the same machine read the same file, so they need no setup.
  Without it, any web page open in the user's browser could read the API (CORS ``*``).
- Rate limits, per client IP: requests (token bucket, like nginx ``limit_req``), open
  WebSockets (like ``limit_conn``) and failed authentications (against guessing).
"""

from __future__ import annotations

import hmac
import logging
import os
import secrets
import time
from pathlib import Path

from aiohttp import web

logger = logging.getLogger(__name__)

TOKEN_ENV = "MOSHPRO_API_TOKEN"
TOKEN_FILE = Path(os.getenv("MOSHPRO_API_TOKEN_FILE") or Path.home() / ".popuri" / "analysis-api-token")

# Paths open without the token (liveness check only, no data)
PUBLIC_PATHS = frozenset({"/health"})

# Per client IP. Polling at the display rate (60 Hz) fits in the request rate.
REQUEST_RATE_PER_S = 120.0
REQUEST_BURST = 240
MAX_WEBSOCKETS_PER_IP = 8
MAX_AUTH_FAILURES_PER_MINUTE = 10


def load_or_create_token(path: Path = TOKEN_FILE) -> str:
    """The API token: environment variable, else token file (created when missing)."""
    token = (os.getenv(TOKEN_ENV) or "").strip()
    if token:
        return token
    try:
        token = path.read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        token = ""
    if token:
        return token
    token = secrets.token_urlsafe(32)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(token + "\n", encoding="utf-8")
    try:
        path.chmod(0o600)  # Owner only (no effect on Windows, where the home folder is private)
    except OSError:
        pass
    logger.info(f"[AnalysisAPIServer] New API token written to {path}")
    return token


def _request_token(request: web.Request) -> str:
    header = request.headers.get("Authorization", "")
    if header.lower().startswith("bearer "):
        return header[7:].strip()
    return request.query.get("token", "")


def _too_many(reason: str) -> web.Response:
    return web.json_response(
        {"detail": "Too many requests, please retry later.", "code": reason},
        status=429,
        headers={"Retry-After": "1"},
    )


class _TokenBucket:
    __slots__ = ("tokens", "updated")

    def __init__(self, burst: float):
        self.tokens = burst
        self.updated = time.monotonic()


class AccessControl:
    """aiohttp middleware state: token check, per-IP request / WebSocket / failure limits."""

    def __init__(
        self,
        token: str,
        rate_per_s: float = REQUEST_RATE_PER_S,
        burst: int = REQUEST_BURST,
        max_websockets: int = MAX_WEBSOCKETS_PER_IP,
        max_auth_failures: int = MAX_AUTH_FAILURES_PER_MINUTE,
    ):
        if not token:
            raise ValueError("an API token is required")
        self._token = token.encode()
        self.rate_per_s = rate_per_s
        self.burst = burst
        self.max_websockets = max_websockets
        self.max_auth_failures = max_auth_failures
        self._buckets: dict[str, _TokenBucket] = {}
        self._failures: dict[str, list[float]] = {}
        self.websockets_per_ip: dict[str, int] = {}

    @staticmethod
    def client_ip(request: web.Request) -> str:
        # Direct connections only (no reverse proxy in front of the local API): the peer address
        return request.remote or "unknown"

    def _allow_request(self, ip: str) -> bool:
        now = time.monotonic()
        bucket = self._buckets.get(ip)
        if bucket is None:
            if len(self._buckets) > 10_000:  # Bound memory against many source addresses
                self._buckets.clear()
            bucket = self._buckets[ip] = _TokenBucket(self.burst)
        bucket.tokens = min(self.burst, bucket.tokens + (now - bucket.updated) * self.rate_per_s)
        bucket.updated = now
        if bucket.tokens < 1:
            return False
        bucket.tokens -= 1
        return True

    def _recent_failures(self, ip: str) -> list[float]:
        cutoff = time.monotonic() - 60
        failures = [t for t in self._failures.get(ip, ()) if t > cutoff]
        if failures:
            self._failures[ip] = failures
        else:
            self._failures.pop(ip, None)
        return failures

    def token_ok(self, request: web.Request) -> bool:
        return hmac.compare_digest(_request_token(request).encode(), self._token)

    @web.middleware
    async def middleware(self, request: web.Request, handler) -> web.StreamResponse:
        ip = self.client_ip(request)
        if not self._allow_request(ip):
            return _too_many("rate_limited")
        if request.path not in PUBLIC_PATHS and request.method != "OPTIONS":
            if len(self._recent_failures(ip)) >= self.max_auth_failures:
                return _too_many("too_many_attempts")
            if not self.token_ok(request):
                self._failures.setdefault(ip, []).append(time.monotonic())
                return web.json_response(
                    {"detail": "Missing or invalid API token.", "code": "unauthorized"},
                    status=401,
                    headers={"WWW-Authenticate": "Bearer"},
                )
        return await handler(request)

    def open_websocket(self, ip: str) -> bool:
        """Count a WebSocket for its client IP; False when the IP already has the maximum."""
        count = self.websockets_per_ip.get(ip, 0)
        if count >= self.max_websockets:
            return False
        self.websockets_per_ip[ip] = count + 1
        return True

    def close_websocket(self, ip: str) -> None:
        count = self.websockets_per_ip.get(ip, 0) - 1
        if count > 0:
            self.websockets_per_ip[ip] = count
        else:
            self.websockets_per_ip.pop(ip, None)
