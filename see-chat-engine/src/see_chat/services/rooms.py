"""Room creation (SPEC §7.2) and room read models (SPEC §7.1)."""
from __future__ import annotations

import hashlib
import hmac
import logging
import time
import uuid
from dataclasses import dataclass
from typing import Any, Protocol

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from see_chat.crypto import MessageCipher
from see_chat.db import not_deleted
from see_chat.models import ChatRoom, GroupMember, MatchGroup, Message, RoomAiState, User
from see_chat.services.membership import member_rooms_stmt
from see_chat.services.messages import encrypt_for_room, serialize

log = logging.getLogger(__name__)

ROOM_CREATED_TEXT = "Room created"


# ---------------------------------------------------------------- HMAC
def sign(secret: str, timestamp: str, body: bytes) -> str:
    msg = timestamp.encode() + b"." + body
    return hmac.new(secret.encode(), msg, hashlib.sha256).hexdigest()


def verify_hmac(
    secret: str,
    timestamp: str | None,
    body: bytes,
    signature: str | None,
    *,
    max_skew_s: int = 300,
    now: float | None = None,
) -> bool:
    if not timestamp or not signature:
        return False
    try:
        ts = int(timestamp)
    except ValueError:
        return False
    if abs((now if now is not None else time.time()) - ts) > max_skew_s:
        return False
    expected = sign(secret, timestamp, body)
    sig = signature.strip().lower().removeprefix("sha256=")
    return hmac.compare_digest(expected, sig)


# ---------------------------------------------------------------- job queue seam (Phase 6)
class JobQueue(Protocol):
    async def enqueue_icebreaker(self, room_id: uuid.UUID) -> None: ...


class NoopJobQueue:
    """Placeholder until the AI agent worker exists (Phase 6)."""

    async def enqueue_icebreaker(self, room_id: uuid.UUID) -> None:
        log.debug("icebreaker queued (noop) for room %s", room_id)


# ---------------------------------------------------------------- create
class GroupNotFound(Exception):
    pass


class GroupNotActive(Exception):
    pass


@dataclass(frozen=True, slots=True)
class CreateResult:
    room_id: uuid.UUID
    created: bool


async def create_room(
    session: AsyncSession, cipher: MessageCipher, group_id: uuid.UUID
) -> CreateResult:
    """Idempotent on group_id. One transaction: chat_rooms + room_ai_states + system message."""
    async with session.begin():
        # No FOR UPDATE here: row locks need UPDATE privilege and see_chat has only SELECT on
        # match_groups. Concurrent creates are resolved by ON CONFLICT (group_id) below.
        group = await session.scalar(
            not_deleted(select(MatchGroup).where(MatchGroup.id == group_id), MatchGroup)
        )
        if group is None:
            raise GroupNotFound
        existing = await session.scalar(select(ChatRoom.id).where(ChatRoom.group_id == group_id))
        if existing is not None:
            return CreateResult(existing, False)
        if group.status != "active":
            raise GroupNotActive

        room_id = await session.scalar(
            pg_insert(ChatRoom)
            .values(group_id=group_id)
            .on_conflict_do_nothing(index_elements=[ChatRoom.group_id])
            .returning(ChatRoom.id)
        )
        if room_id is None:  # lost a race with a concurrent create
            existing = await session.scalar(
                select(ChatRoom.id).where(ChatRoom.group_id == group_id)
            )
            assert existing is not None
            return CreateResult(existing, False)

        await session.execute(pg_insert(RoomAiState).values(room_id=room_id))
        await session.execute(
            pg_insert(Message).values(
                room_id=room_id,
                sender_id=None,
                sender_type="system",
                message_type="system",
                **encrypt_for_room(cipher, room_id, ROOM_CREATED_TEXT),
            )
        )
    return CreateResult(room_id, True)


# ---------------------------------------------------------------- reads
async def list_my_rooms(
    session: AsyncSession, cipher: MessageCipher, user_id: uuid.UUID
) -> list[dict[str, Any]]:
    rooms = list(await session.scalars(member_rooms_stmt(user_id)))
    if not rooms:
        return []
    ids = [r.id for r in rooms]
    # Latest non-deleted message per room (DISTINCT ON uses idx_messages_room_created_id).
    last_stmt = (
        not_deleted(select(Message).where(Message.room_id.in_(ids)), Message)
        .order_by(Message.room_id, Message.created_at.desc(), Message.id.desc())
        .distinct(Message.room_id)
    )
    last = {m.room_id: m for m in await session.scalars(last_stmt)}
    out = []
    for r in rooms:
        m = last.get(r.id)
        out.append(
            {
                "id": str(r.id),
                "group_id": str(r.group_id),
                "ai_enabled": r.ai_enabled,
                "created_at": r.created_at.isoformat(),
                # Reply preview omitted in the list view.
                "last_message": _strip_reply(serialize(cipher, m)) if m else None,
            }
        )
    out.sort(
        key=lambda x: (x["last_message"] or {}).get("created_at") or x["created_at"],
        reverse=True,
    )
    return out


def _strip_reply(d: dict[str, Any]) -> dict[str, Any]:
    d.pop("reply_to", None)
    return d


async def get_room(session: AsyncSession, room_id: uuid.UUID) -> dict[str, Any] | None:
    room = await session.scalar(
        not_deleted(select(ChatRoom).where(ChatRoom.id == room_id), ChatRoom)
    )
    if room is None:
        return None
    members_stmt = not_deleted(
        select(User.id, User.display_name)
        .join(GroupMember, GroupMember.user_id == User.id)
        .where(
            GroupMember.group_id == room.group_id,
            GroupMember.consent_status == "accepted",
            GroupMember.member_status == "active",
        )
        .order_by(GroupMember.joined_at),
        GroupMember,
        User,
    )
    members = [
        {"user_id": str(uid), "display_name": name}
        for uid, name in (await session.execute(members_stmt)).all()
    ]
    return {
        "id": str(room.id),
        "group_id": str(room.group_id),
        "ai_enabled": room.ai_enabled,
        "created_at": room.created_at.isoformat(),
        "members": members,
    }
