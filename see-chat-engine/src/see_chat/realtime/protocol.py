"""WebSocket frame schemas and per-socket helpers (SPEC §7.3)."""
from __future__ import annotations

import time
import uuid
from collections import OrderedDict, deque
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter


class _Frame(BaseModel):
    model_config = ConfigDict(extra="ignore")


class MessageSend(_Frame):
    type: Literal["message.send"]
    client_msg_id: uuid.UUID
    text: str
    reply_to_id: uuid.UUID | None = None
    thread_root_id: uuid.UUID | None = None


class MessageDelete(_Frame):
    type: Literal["message.delete"]
    message_id: uuid.UUID


class ReactionChange(_Frame):
    type: Literal["reaction.add", "reaction.remove"]
    message_id: uuid.UUID
    emoji: str  # validated by services.reactions (clear error code instead of bad_frame)


class Ping(_Frame):
    type: Literal["ping"]


class Pong(_Frame):
    # Reply to a server-initiated ping. Only refreshes the idle timer.
    type: Literal["pong"]


ClientFrame = Annotated[
    MessageSend | MessageDelete | ReactionChange | Ping | Pong, Field(discriminator="type")
]
client_frame_adapter: TypeAdapter[Any] = TypeAdapter(ClientFrame)


def error(code: str, detail: str = "") -> dict[str, Any]:
    return {"type": "error", "code": code, "detail": detail}


def ack_ok(client_msg_id: uuid.UUID, message: dict[str, Any]) -> dict[str, Any]:
    return {"type": "ack", "client_msg_id": str(client_msg_id), "message": message}


def ack_err(client_msg_id: uuid.UUID, code: str, detail: str = "") -> dict[str, Any]:
    return {
        "type": "ack",
        "client_msg_id": str(client_msg_id),
        "error": {"code": code, "detail": detail},
    }


class RateLimiter:
    """Sliding window: at most `limit` events per `window_s` seconds."""

    def __init__(self, limit: int, window_s: float, clock=time.monotonic) -> None:
        self._limit = limit
        self._window = window_s
        self._clock = clock
        self._events: deque[float] = deque()

    def allow(self) -> bool:
        now = self._clock()
        while self._events and now - self._events[0] >= self._window:
            self._events.popleft()
        if len(self._events) >= self._limit:
            return False
        self._events.append(now)
        return True


class AckCache:
    """Per-socket idempotency (SPEC §5.2 MVP): remember recent ACKs by client_msg_id."""

    def __init__(self, maxsize: int = 256) -> None:
        self._data: OrderedDict[uuid.UUID, dict[str, Any]] = OrderedDict()
        self._max = maxsize

    def get(self, key: uuid.UUID) -> dict[str, Any] | None:
        return self._data.get(key)

    def put(self, key: uuid.UUID, ack: dict[str, Any]) -> None:
        self._data[key] = ack
        self._data.move_to_end(key)
        while len(self._data) > self._max:
            self._data.popitem(last=False)
