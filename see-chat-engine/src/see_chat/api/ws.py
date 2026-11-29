"""WebSocket for a chat room (SPEC §7.3): wss://<host>/ws/rooms/{room_id}?token=<jwt>

Flow: Origin check → token → membership → `ready` → frame loop. Custom close codes are sent after
`accept()` because a close before accept becomes a plain HTTP 403 that clients can't distinguish.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import uuid
from typing import Any

from fastapi import APIRouter, WebSocket, status
from pydantic import ValidationError
from starlette.websockets import WebSocketDisconnect, WebSocketState

from see_chat.auth import AuthError
from see_chat.realtime import protocol as p
from see_chat.services import messages, reactions
from see_chat.services.membership import is_member

log = logging.getLogger(__name__)
router = APIRouter()

CLOSE_INVALID_TOKEN = 4401
CLOSE_FORBIDDEN = 4403
CLOSE_IDLE = 4408


class _Close(Exception):
    def __init__(self, code: int, reason: str = "") -> None:
        self.code = code
        self.reason = reason


@router.websocket("/ws/rooms/{room_id}")
async def room_ws(ws: WebSocket, room_id: uuid.UUID) -> None:
    app = ws.app
    settings = app.state.settings
    allowed = settings.allowed_origins
    if allowed and ws.headers.get("origin") not in allowed:
        await ws.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    await ws.accept()

    token = ws.query_params.get("token")
    try:
        if not token:
            raise AuthError("missing token")
        user_id = app.state.authenticator.authenticate(token)
    except AuthError:
        await ws.close(code=CLOSE_INVALID_TOKEN, reason="invalid token")
        return

    db = app.state.db
    try:
        async with db.sessionmaker() as session:
            ok = await is_member(session, room_id, user_id)
    except Exception as exc:  # noqa: BLE001 - DB down etc.: close cleanly, log type only
        log.error("membership check failed for room %s: %s", room_id, type(exc).__name__)
        await ws.close(code=status.WS_1011_INTERNAL_ERROR, reason="server error")
        return
    if not ok:
        await ws.close(code=CLOSE_FORBIDDEN, reason="not a member")
        return

    manager = app.state.connections
    await manager.connect(room_id, user_id, ws)
    conn = _Connection(ws, room_id, user_id)
    pinger = asyncio.create_task(_ping_loop(ws, settings.ws_ping_interval_s))
    try:
        await ws.send_json({"type": "ready", "room_id": str(room_id), "user_id": str(user_id)})
        await conn.run()
    except _Close as c:
        with contextlib.suppress(Exception):
            await ws.close(code=c.code, reason=c.reason)
    except WebSocketDisconnect:
        pass
    except Exception as exc:  # noqa: BLE001 - never leak a traceback to the client
        log.error("socket error in room %s: %s", room_id, type(exc).__name__)
        with contextlib.suppress(Exception):
            await ws.close(code=status.WS_1011_INTERNAL_ERROR, reason="server error")
    finally:
        pinger.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await pinger
        await manager.disconnect(room_id, ws)


async def _ping_loop(ws: WebSocket, interval: float) -> None:
    while True:
        await asyncio.sleep(interval)
        if ws.application_state != WebSocketState.CONNECTED:
            return
        try:
            await ws.send_json({"type": "ping"})
        except Exception:  # noqa: BLE001 - the receive loop will notice the disconnect
            return


class _Connection:
    def __init__(self, ws: WebSocket, room_id: uuid.UUID, user_id: uuid.UUID) -> None:
        s = ws.app.state.settings
        self.ws = ws
        self.room_id = room_id
        self.user_id = user_id
        self.settings = s
        self.state = ws.app.state
        self.limiter = p.RateLimiter(s.ws_rate_limit_count, s.ws_rate_limit_window_s)
        self.acks = p.AckCache()

    async def send(self, event: dict[str, Any]) -> None:
        await self.ws.send_json(event)

    async def run(self) -> None:
        while True:
            try:
                msg = await asyncio.wait_for(self.ws.receive(), self.settings.ws_idle_timeout_s)
            except TimeoutError:
                raise _Close(CLOSE_IDLE, "idle timeout") from None
            if msg["type"] == "websocket.disconnect":
                return
            raw = msg.get("text")
            if raw is None and msg.get("bytes") is not None:
                raw = msg["bytes"]
            if raw is None:
                continue
            size = len(raw.encode() if isinstance(raw, str) else raw)
            if size > self.settings.ws_max_frame_bytes:
                await self.send(p.error("frame_too_large", "frames are limited to 16 KB"))
                continue
            await self.handle_raw(raw)

    async def handle_raw(self, raw: str | bytes) -> None:
        try:
            data = json.loads(raw)
            frame = p.client_frame_adapter.validate_python(data)
        except (json.JSONDecodeError, UnicodeDecodeError, ValidationError):
            await self.send(p.error("bad_frame", "invalid or unknown frame"))
            return

        if isinstance(frame, p.Pong):
            return
        if isinstance(frame, p.Ping):
            await self.send({"type": "pong"})
            return
        if not self.limiter.allow():
            if isinstance(frame, p.MessageSend):
                await self.send(p.ack_err(frame.client_msg_id, "rate_limited", "slow down"))
            else:
                await self.send(p.error("rate_limited", "slow down"))
            return

        if isinstance(frame, p.MessageSend):
            await self.on_send(frame)
        elif isinstance(frame, p.MessageDelete):
            await self.on_delete(frame)
        elif isinstance(frame, p.ReactionChange):
            await self.on_reaction(frame)

    async def _session_as_member(self):
        session = self.state.db.sessionmaker()
        try:
            ok = await is_member(session, self.room_id, self.user_id)
        except BaseException:
            await session.close()
            raise
        if not ok:
            await session.close()
            raise _Close(CLOSE_FORBIDDEN, "no longer a member")
        return session

    async def on_send(self, f: p.MessageSend) -> None:
        cached = self.acks.get(f.client_msg_id)
        if cached is not None:
            await self.send(cached)
            return
        cipher = self.state.cipher
        if cipher is None:
            await self.send(p.ack_err(f.client_msg_id, "unavailable", "encryption not configured"))
            return
        session = await self._session_as_member()
        try:
            message = await messages.send_message(
                session,
                cipher,
                room_id=self.room_id,
                user_id=self.user_id,
                text=f.text,
                reply_to_id=f.reply_to_id,
                thread_root_id=f.thread_root_id,
            )
            thread = (
                await messages.thread_summary(session, self.room_id, f.thread_root_id)
                if f.thread_root_id
                else None
            )
        except messages.MessageError as exc:
            ack = p.ack_err(f.client_msg_id, exc.code, exc.detail)
            await self.send(ack)
            return
        except Exception:
            log.exception("send failed in room %s", self.room_id)
            await self.send(p.ack_err(f.client_msg_id, "internal", "could not send"))
            return
        finally:
            await session.close()

        ack = p.ack_ok(f.client_msg_id, message)
        self.acks.put(f.client_msg_id, ack)
        await self.send(ack)
        await self.state.connections.broadcast(
            self.room_id, {"type": "message.new", "message": message}, exclude=self.ws
        )
        if thread is not None:
            await self.state.connections.broadcast(
                self.room_id, {"type": "thread.updated", **thread}
            )
        try:
            await self.state.message_hooks.on_user_message(self.room_id, message)
        except Exception:
            log.exception("message hook failed in room %s", self.room_id)

    async def on_delete(self, f: p.MessageDelete) -> None:
        session = await self._session_as_member()
        thread = None
        try:
            root_id = await messages.delete_message(
                session, room_id=self.room_id, user_id=self.user_id, message_id=f.message_id
            )
            if root_id is not None:
                thread = await messages.thread_summary(session, self.room_id, root_id)
        except messages.MessageError as exc:
            await self.send(p.error(exc.code, exc.detail))
            return
        finally:
            await session.close()
        await self.state.connections.broadcast(
            self.room_id, {"type": "message.deleted", "message_id": str(f.message_id)}
        )
        if thread is not None:
            await self.state.connections.broadcast(
                self.room_id, {"type": "thread.updated", **thread}
            )

    async def on_reaction(self, f: p.ReactionChange) -> None:
        session = await self._session_as_member()
        op = reactions.add_reaction if f.type == "reaction.add" else reactions.remove_reaction
        try:
            state = await op(
                session,
                room_id=self.room_id,
                user_id=self.user_id,
                message_id=f.message_id,
                emoji=f.emoji,
            )
        except messages.MessageError as exc:
            await self.send(p.error(exc.code, exc.detail))
            return
        finally:
            await session.close()
        await self.state.connections.broadcast(
            self.room_id, {"type": "reaction.updated", **state}
        )
