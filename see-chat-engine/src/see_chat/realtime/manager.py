"""WebSocket connection registry and per-room fan-out.

A single VPS means in-process state is enough. If the service ever runs on more than one process,
implement this same interface on top of Postgres LISTEN/NOTIFY or Redis pub/sub, and the routes
won't need to change.
"""
from __future__ import annotations

import asyncio
import logging
import uuid
from typing import Any, Protocol

from fastapi import WebSocket

log = logging.getLogger(__name__)


class ConnectionManager(Protocol):
    async def connect(self, room_id: uuid.UUID, user_id: uuid.UUID, ws: WebSocket) -> None:
        """Register an already-accepted socket under a room."""

    async def disconnect(self, room_id: uuid.UUID, ws: WebSocket) -> None:
        """Remove a socket (on close or error). Must be idempotent."""

    async def broadcast(
        self, room_id: uuid.UUID, event: dict[str, Any], *, exclude: WebSocket | None = None
    ) -> None:
        """Send a JSON event to every socket in the room. Dead sockets get dropped, not raised."""

    def online_user_ids(self, room_id: uuid.UUID) -> set[uuid.UUID]:
        """Users with at least one open socket in the room (for presence)."""


class InMemoryConnectionManager:
    """Single-process implementation."""

    def __init__(self, send_timeout_s: float = 5.0) -> None:
        self._rooms: dict[uuid.UUID, dict[WebSocket, uuid.UUID]] = {}
        self._lock = asyncio.Lock()
        self._send_timeout = send_timeout_s

    async def connect(self, room_id: uuid.UUID, user_id: uuid.UUID, ws: WebSocket) -> None:
        async with self._lock:
            self._rooms.setdefault(room_id, {})[ws] = user_id

    async def disconnect(self, room_id: uuid.UUID, ws: WebSocket) -> None:
        async with self._lock:
            sockets = self._rooms.get(room_id)
            if sockets is None:
                return
            sockets.pop(ws, None)
            if not sockets:
                del self._rooms[room_id]

    async def broadcast(
        self, room_id: uuid.UUID, event: dict[str, Any], *, exclude: WebSocket | None = None
    ) -> None:
        async with self._lock:
            targets = [ws for ws in self._rooms.get(room_id, {}) if ws is not exclude]
        if not targets:
            return
        results = await asyncio.gather(
            *(asyncio.wait_for(ws.send_json(event), self._send_timeout) for ws in targets),
            return_exceptions=True,
        )
        for ws, res in zip(targets, results, strict=True):
            if isinstance(res, BaseException):
                log.info("dropping dead socket in room %s: %s", room_id, type(res).__name__)
                await self.disconnect(room_id, ws)

    def online_user_ids(self, room_id: uuid.UUID) -> set[uuid.UUID]:
        return set(self._rooms.get(room_id, {}).values())

    def socket_count(self, room_id: uuid.UUID) -> int:
        return len(self._rooms.get(room_id, {}))
