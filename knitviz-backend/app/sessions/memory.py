"""In-memory TTL + LRU SessionStore with non-blocking per-session turn locks."""

from __future__ import annotations

import asyncio
import time
from collections import OrderedDict
from typing import Any, Optional

from app.sessions.base import SessionRecord


class InMemorySessionStore:
    def __init__(self, *, ttl_seconds: float = 1800.0, max_sessions: int = 500) -> None:
        self._ttl = ttl_seconds
        self._max_sessions = max_sessions
        self._guard = asyncio.Lock()
        self._sessions: OrderedDict[str, SessionRecord] = OrderedDict()
        self._in_flight: set[str] = set()

    def _evict_expired(self, now: float) -> None:
        expired = [
            sid
            for sid, rec in self._sessions.items()
            if sid not in self._in_flight and (now - rec.last_access > self._ttl)
        ]
        for sid in expired:
            del self._sessions[sid]

    async def create(self, pattern: Optional[Any] = None) -> SessionRecord:
        now = time.monotonic()
        record = SessionRecord(pattern=pattern, created_at=now, last_access=now)
        async with self._guard:
            self._evict_expired(now)
            self._sessions[record.session_id] = record
            self._sessions.move_to_end(record.session_id)
            while len(self._sessions) > self._max_sessions:
                victim_id = next((sid for sid in self._sessions if sid not in self._in_flight), None)
                if victim_id is None:
                    break
                del self._sessions[victim_id]
        return record

    async def get(self, session_id: str) -> Optional[SessionRecord]:
        now = time.monotonic()
        async with self._guard:
            self._evict_expired(now)
            record = self._sessions.get(session_id)
            if record is None:
                return None
            record.last_access = now
            self._sessions.move_to_end(session_id)
            return record

    async def save(self, record: SessionRecord) -> None:
        now = time.monotonic()
        async with self._guard:
            record.last_access = now
            if record.session_id in self._sessions:
                self._sessions[record.session_id] = record
                self._sessions.move_to_end(record.session_id)

    async def is_in_flight(self, session_id: str) -> bool:
        async with self._guard:
            return session_id in self._in_flight

    async def delete(self, session_id: str) -> bool:
        async with self._guard:
            if session_id in self._in_flight:
                raise RuntimeError("Session is busy with an active request")
            return self._sessions.pop(session_id, None) is not None

    async def try_acquire_turn(self, session_id: str) -> bool:
        async with self._guard:
            if session_id not in self._sessions or session_id in self._in_flight:
                return False
            self._in_flight.add(session_id)
            return True

    async def release_turn(self, session_id: str) -> None:
        async with self._guard:
            self._in_flight.discard(session_id)
