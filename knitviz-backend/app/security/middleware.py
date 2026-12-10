"""Pure ASGI public security middleware: Host, Origin/CORS, duplicate headers, slowloris/body/nesting caps, headers."""

from __future__ import annotations

import asyncio
import ipaddress
import json
import re
import secrets
from typing import Any, Callable

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.config import Settings

_METHODS_WITH_BODY = frozenset({"POST", "PUT", "PATCH"})
_ALLOWED_CORS_METHODS = "GET, POST, DELETE, OPTIONS"
_ALLOWED_CORS_HEADERS = "Content-Type"
_SINGLETON_HEADERS = frozenset({b"host", b"origin", b"content-length"})
_IPV6_HOST_RE = re.compile(r"^\[([0-9a-fA-F:]+)\](?::(\d{1,5}))?$")
_HOST_PORT_RE = re.compile(r"^([a-z0-9.\-]+)(?::(\d{1,5}))?$")
MAX_JSON_DEPTH = 32


def extract_host_name(header_value: str) -> str | None:
    """Strictly parse Host header; returns lowercase hostname or None if malformed."""
    value = header_value.strip().lower()
    if not value or any(ch.isspace() for ch in value):
        return None
    if value.startswith("["):
        m = _IPV6_HOST_RE.match(value)
        if not m:
            return None
        try:
            return str(ipaddress.IPv6Address(m.group(1)))
        except ValueError:
            return None
    m = _HOST_PORT_RE.match(value)
    if not m:
        return None
    return m.group(1)


def _json_depth_exceeded(data: bytes, max_depth: int = MAX_JSON_DEPTH) -> bool:
    """Linear scan rejecting deeply nested JSON before Python's json.loads can hit RecursionError."""
    depth = 0
    in_string = False
    escaped = False
    for byte in data:
        if in_string:
            if escaped:
                escaped = False
            elif byte == 0x5C:  # backslash
                escaped = True
            elif byte == 0x22:  # quote
                in_string = False
            continue
        if byte == 0x22:
            in_string = True
        elif byte in (0x7B, 0x5B):  # { or [
            depth += 1
            if depth > max_depth:
                return True
        elif byte in (0x7D, 0x5D):  # } or ]
            depth = max(0, depth - 1)
    return False


def _reject_nan_constant(token: str) -> Any:
    raise ValueError(f"Non-standard JSON constant {token!r} is not allowed")


class SecurityMiddleware:
    """Enforces public API security invariants before any FastAPI route executes."""

    def __init__(self, app: ASGIApp, settings_getter: Callable[[], Settings]) -> None:
        self.app = app
        self._get_settings = settings_getter

    async def _send_json(
        self,
        send: Send,
        status: int,
        payload: dict[str, Any],
        *,
        request_id: str,
        cors_origin: str | None = None,
    ) -> None:
        raw = json.dumps(payload, allow_nan=False).encode("utf-8")
        headers = self._base_headers(request_id=request_id, cors_origin=cors_origin)
        headers.extend(
            [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(raw)).encode("ascii")),
            ]
        )
        await send({"type": "http.response.start", "status": status, "headers": headers})
        await send({"type": "http.response.body", "body": raw})

    def _base_headers(self, *, request_id: str, cors_origin: str | None) -> list[tuple[bytes, bytes]]:
        headers: list[tuple[bytes, bytes]] = [
            (b"x-content-type-options", b"nosniff"),
            (b"x-frame-options", b"DENY"),
            (b"referrer-policy", b"no-referrer"),
            (b"cache-control", b"no-store"),
            (b"permissions-policy", b"geolocation=(), microphone=(), camera=()"),
            (b"x-request-id", request_id.encode("ascii")),
            (b"vary", b"Origin"),
        ]
        if cors_origin:
            headers.extend(
                [
                    (b"access-control-allow-origin", cors_origin.encode("ascii")),
                    (b"access-control-allow-methods", _ALLOWED_CORS_METHODS.encode("ascii")),
                    (b"access-control-allow-headers", _ALLOWED_CORS_HEADERS.encode("ascii")),
                    (b"access-control-max-age", b"600"),
                ]
            )
        return headers

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        settings = self._get_settings()
        request_id = secrets.token_hex(8)
        method = str(scope.get("method", "GET")).upper()

        # 0. Reject duplicate singleton headers (Host / Origin / Content-Length smuggling defense)
        raw_headers: dict[bytes, str] = {}
        for k, v in scope.get("headers", []):
            kl = k.lower()
            if kl in _SINGLETON_HEADERS and kl in raw_headers:
                await self._send_json(send, 400, {"error": "Duplicate security-sensitive header"}, request_id=request_id)
                return
            raw_headers[kl] = v.decode("latin-1")

        # 1. Strict Host header validation (DNS-rebinding & missing-Host defense)
        host_header = raw_headers.get(b"host")
        parsed_host = extract_host_name(host_header) if host_header is not None else None
        if parsed_host is None or parsed_host not in settings.allowed_hosts:
            await self._send_json(send, 403, {"error": "Host not allowed"}, request_id=request_id)
            return

        # 2. Origin header validation (strict allowlist; rejects 'null' and unknown origins)
        origin_header = raw_headers.get(b"origin")
        cors_origin: str | None = None
        if origin_header is not None:
            cleaned_origin = origin_header.strip().rstrip("/")
            if cleaned_origin not in settings.editor_origins:
                await self._send_json(send, 403, {"error": "Origin not allowed"}, request_id=request_id)
                return
            cors_origin = cleaned_origin

        # 3. CORS preflight
        if method == "OPTIONS":
            headers = self._base_headers(request_id=request_id, cors_origin=cors_origin)
            headers.append((b"content-length", b"0"))
            await send({"type": "http.response.start", "status": 204, "headers": headers})
            await send({"type": "http.response.body", "body": b""})
            return

        # 4. Strict JSON Content-Type + declared Content-Length check on mutating requests
        if method in _METHODS_WITH_BODY:
            content_type = raw_headers.get(b"content-type", "").split(";", 1)[0].strip().lower()
            if content_type != "application/json":
                await self._send_json(
                    send,
                    415,
                    {"error": "Content-Type must be application/json"},
                    request_id=request_id,
                    cors_origin=cors_origin,
                )
                return
            content_length_raw = raw_headers.get(b"content-length")
            if content_length_raw is not None:
                try:
                    declared = int(content_length_raw)
                except ValueError:
                    await self._send_json(send, 400, {"error": "Invalid Content-Length"}, request_id=request_id, cors_origin=cors_origin)
                    return
                if declared < 0:
                    await self._send_json(send, 400, {"error": "Invalid Content-Length"}, request_id=request_id, cors_origin=cors_origin)
                    return
                if declared > settings.max_body_bytes:
                    await self._send_json(
                        send,
                        413,
                        {"error": f"Request body exceeds {settings.max_body_bytes} bytes"},
                        request_id=request_id,
                        cors_origin=cors_origin,
                    )
                    return

        # 5. Bounded + timed body buffering (chunked bomb, slowloris, deep-nesting, and NaN/Inf defense)
        buffered_body: bytes | None = None
        if method in _METHODS_WITH_BODY:
            chunks: list[bytes] = []
            received_bytes = 0
            try:
                async with asyncio.timeout(settings.body_read_timeout_s):
                    while True:
                        message = await receive()
                        msg_type = message.get("type")
                        if msg_type == "http.disconnect":
                            return
                        if msg_type == "http.request":
                            chunk = message.get("body", b"")
                            if chunk:
                                received_bytes += len(chunk)
                                if received_bytes > settings.max_body_bytes:
                                    await self._send_json(
                                        send,
                                        413,
                                        {"error": f"Request body exceeds {settings.max_body_bytes} bytes"},
                                        request_id=request_id,
                                        cors_origin=cors_origin,
                                    )
                                    return
                                chunks.append(chunk)
                            if not message.get("more_body", False):
                                break
            except TimeoutError:
                await self._send_json(send, 408, {"error": "Request body read timed out"}, request_id=request_id, cors_origin=cors_origin)
                return

            buffered_body = b"".join(chunks)
            if buffered_body:
                if _json_depth_exceeded(buffered_body):
                    await self._send_json(send, 400, {"error": "JSON nesting depth exceeded"}, request_id=request_id, cors_origin=cors_origin)
                    return
                try:
                    json.loads(buffered_body, parse_constant=_reject_nan_constant)
                except (json.JSONDecodeError, UnicodeDecodeError, ValueError, RecursionError):
                    await self._send_json(send, 400, {"error": "Invalid request JSON"}, request_id=request_id, cors_origin=cors_origin)
                    return

        body_replayed = False

        async def guarded_receive() -> Message:
            nonlocal body_replayed
            if buffered_body is not None and not body_replayed:
                body_replayed = True
                return {"type": "http.request", "body": buffered_body, "more_body": False}
            return await receive()

        async def guarded_send(message: Message) -> None:
            if message["type"] == "http.response.start":
                existing = list(message.get("headers", []))
                existing_keys = {k.lower() for k, _ in existing}
                for key, val in self._base_headers(request_id=request_id, cors_origin=cors_origin):
                    if key not in existing_keys:
                        existing.append((key, val))
                message = {**message, "headers": existing}
            await send(message)

        await self.app(scope, guarded_receive, guarded_send)
