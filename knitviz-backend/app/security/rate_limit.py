"""Async rate limiting protocol (in-memory sliding window now; Redis-swappable later)."""

from __future__ import annotations

import asyncio
import ipaddress
import math
import time
from collections import OrderedDict, deque
from dataclasses import dataclass
from typing import Protocol

from starlette.requests import Request


@dataclass(frozen=True)
class RateLimitDecision:
    allowed: bool
    limit: int
    remaining: int
    retry_after_seconds: int = 0


class RateLimiter(Protocol):
    """Protocol designed for clean swap to Redis (INCR/EXPIRE or Lua token bucket)."""

    async def check_and_consume(self, key: str, limit: int, window_seconds: float) -> RateLimitDecision: ...

    async def try_acquire_inflight(self, ip: str, max_concurrent: int) -> bool: ...

    async def release_inflight(self, ip: str) -> None: ...


class InMemoryRateLimiter:
    """Bounded sliding-window rate limiter and per-IP concurrency guard."""

    def __init__(self, *, max_keys: int = 10_000) -> None:
        self._max_keys = max_keys
        self._lock = asyncio.Lock()
        self._buckets: OrderedDict[str, deque[float]] = OrderedDict()
        self._inflight: dict[str, int] = {}

    async def check_and_consume(self, key: str, limit: int, window_seconds: float) -> RateLimitDecision:
        now = time.monotonic()
        cutoff = now - window_seconds
        async with self._lock:
            bucket = self._buckets.get(key)
            if bucket is None:
                bucket = deque()
                self._buckets[key] = bucket
            else:
                self._buckets.move_to_end(key)

            while bucket and bucket[0] <= cutoff:
                bucket.popleft()

            if len(bucket) >= limit:
                retry_after = max(1, math.ceil(window_seconds - (now - bucket[0])))
                return RateLimitDecision(
                    allowed=False,
                    limit=limit,
                    remaining=0,
                    retry_after_seconds=retry_after,
                )

            bucket.append(now)
            while len(self._buckets) > self._max_keys:
                self._buckets.popitem(last=False)

            return RateLimitDecision(
                allowed=True,
                limit=limit,
                remaining=max(0, limit - len(bucket)),
                retry_after_seconds=0,
            )

    async def try_acquire_inflight(self, ip: str, max_concurrent: int) -> bool:
        async with self._lock:
            current = self._inflight.get(ip, 0)
            if current >= max_concurrent:
                return False
            self._inflight[ip] = current + 1
            return True

    async def release_inflight(self, ip: str) -> None:
        async with self._lock:
            current = self._inflight.get(ip, 0)
            if current <= 1:
                self._inflight.pop(ip, None)
            else:
                self._inflight[ip] = current - 1


def client_ip_from_request(
    request: Request,
    *,
    trust_proxy: bool = False,
    trusted_hops: int = 1,
) -> str:
    """Resolve client IP safely.

    When `trust_proxy=True`, reads from the right of `X-Forwarded-For` (`parts[-trusted_hops]`),
    matching standard reverse proxies (Nginx/Caddy/Traefik/ALB) that append the real client IP,
    and validates it as an IP address so attacker-supplied leftmost entries cannot spoof identity.
    """
    if trust_proxy:
        forwarded = request.headers.get("x-forwarded-for", "")
        if forwarded:
            parts = [p.strip() for p in forwarded.split(",") if p.strip()]
            idx = max(0, len(parts) - max(1, trusted_hops))
            if parts:
                candidate = parts[idx][:64]
                try:
                    return str(ipaddress.ip_address(candidate))
                except ValueError:
                    pass
    if request.client and request.client.host:
        return request.client.host[:64]
    return "unknown"
