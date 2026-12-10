"""Session storage protocol and models (in-memory now; Redis-swappable later)."""

from __future__ import annotations

import secrets
import time
from dataclasses import dataclass, field
from typing import Any, Optional, Protocol


@dataclass
class SessionRecord:
    session_id: str = field(default_factory=lambda: secrets.token_hex(16))
    pattern: Optional[Any] = None  # KnittingPattern
    uv_paint: dict[str, Optional[str]] = field(default_factory=dict)
    active_view: str = "pattern"
    context: Optional[dict[str, Any]] = None
    context_text: str = ""
    messages: list[dict[str, Any]] = field(default_factory=list)
    turn_count: int = 0
    created_at: float = field(default_factory=time.monotonic)
    last_access: float = field(default_factory=time.monotonic)


class SessionStore(Protocol):
    """Async session store interface designed for seamless Redis replacement."""

    async def create(self, pattern: Optional[Any] = None) -> SessionRecord: ...

    async def get(self, session_id: str) -> Optional[SessionRecord]: ...

    async def save(self, record: SessionRecord) -> None: ...

    async def delete(self, session_id: str) -> bool: ...

    async def try_acquire_turn(self, session_id: str) -> bool: ...

    async def release_turn(self, session_id: str) -> None: ...
