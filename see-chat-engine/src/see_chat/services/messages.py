"""Messages: send, soft delete, history, threads (SPEC §5, §6, §7.1).

Bodies are AES-256-GCM encrypted with room_id as AAD. Plaintext never goes to logs.
Threads are one level deep: `thread_root_id IS NULL` is the main chat, otherwise the message is a
reply in the thread of that main-chat root.
"""
from __future__ import annotations

import base64
import binascii
import logging
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol

from cryptography.exceptions import InvalidTag
from sqlalchemy import func, insert, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from see_chat.crypto import EncryptedBody, MessageCipher
from see_chat.db import not_deleted, soft_delete
from see_chat.models import Message, MessageReaction

log = logging.getLogger(__name__)

MAX_TEXT_LEN = 4000
DEFAULT_PAGE = 50
MAX_PAGE = 100
MAX_THREAD_PARTICIPANTS = 3


class MessageError(Exception):
    """Business-rule failure. `code` goes to the client."""

    def __init__(self, code: str, detail: str = "") -> None:
        super().__init__(code)
        self.code = code
        self.detail = detail


# ---------------------------------------------------------------- hooks (the AI agent plugs in)
class MessageHooks(Protocol):
    async def on_user_message(self, room_id: uuid.UUID, message: dict[str, Any]) -> None: ...


class NoopMessageHooks:
    async def on_user_message(self, room_id: uuid.UUID, message: dict[str, Any]) -> None:
        return None


# ---------------------------------------------------------------- text / crypto helpers
def validate_text(text: str) -> str:
    if not isinstance(text, str) or not text.strip():
        raise MessageError("empty", "message text is empty")
    if len(text) > MAX_TEXT_LEN:
        raise MessageError("too_long", f"message text exceeds {MAX_TEXT_LEN} characters")
    return text


def encrypt_for_room(cipher: MessageCipher, room_id: uuid.UUID, text: str) -> dict[str, bytes]:
    enc = cipher.encrypt(text, aad=room_id.bytes)
    return {"body_encrypted": enc.ciphertext, "encryption_iv": enc.iv, "encryption_tag": enc.tag}


def decrypt_message(cipher: MessageCipher, m: Message) -> str | None:
    try:
        return cipher.decrypt(
            EncryptedBody(m.body_encrypted, m.encryption_iv or b"", m.encryption_tag or b""),
            aad=m.room_id.bytes,
        )
    except (InvalidTag, ValueError):
        log.error("could not decrypt message %s", m.id)
        return None


# ---------------------------------------------------------------- cursor
@dataclass(frozen=True, slots=True)
class Cursor:
    created_at: datetime
    id: uuid.UUID


def encode_cursor(created_at: datetime, msg_id: uuid.UUID) -> str:
    raw = f"{created_at.isoformat()}|{msg_id}".encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_cursor(value: str) -> Cursor:
    try:
        padded = value + "=" * (-len(value) % 4)
        ts, _, mid = base64.urlsafe_b64decode(padded).decode().partition("|")
        created = datetime.fromisoformat(ts)
        if created.tzinfo is None:
            raise ValueError("naive timestamp")
        return Cursor(created, uuid.UUID(mid))
    except (binascii.Error, UnicodeDecodeError, ValueError) as exc:
        raise MessageError("bad_cursor", "invalid cursor") from exc


# ---------------------------------------------------------------- serialization
def _iso(dt: datetime | None) -> str | None:
    return dt.isoformat() if dt else None


def serialize(
    cipher: MessageCipher,
    m: Message,
    reply_target: Message | None = None,
    *,
    thread: dict[str, Any] | None = None,
    reactions: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": str(m.id),
        "room_id": str(m.room_id),
        "sender_id": str(m.sender_id) if m.sender_id else None,
        "sender_type": m.sender_type,
        "message_type": m.message_type,
        "text": decrypt_message(cipher, m),
        "created_at": _iso(m.created_at),
        "edited_at": _iso(m.edited_at),
        "reply_to": None,
        "thread_root_id": str(m.thread_root_id) if m.thread_root_id else None,
        "thread": thread,
        "reactions": reactions or [],
    }
    if m.reply_to_message_id is not None:
        if reply_target is None or reply_target.is_deleted:
            out["reply_to"] = {"id": str(m.reply_to_message_id), "deleted": True}
        else:
            out["reply_to"] = {
                "id": str(reply_target.id),
                "deleted": False,
                "sender_id": str(reply_target.sender_id) if reply_target.sender_id else None,
                "sender_type": reply_target.sender_type,
                "text": decrypt_message(cipher, reply_target),
            }
    return out


async def _load_reply_targets(
    session: AsyncSession, room_id: uuid.UUID, ids: set[uuid.UUID]
) -> dict[uuid.UUID, Message]:
    """Loads reply targets *including* deleted ones, so serialize() can mark them deleted."""
    if not ids:
        return {}
    rows = await session.scalars(
        select(Message).where(Message.room_id == room_id, Message.id.in_(ids))
    )
    return {m.id: m for m in rows}


# ---------------------------------------------------------------- commands
async def check_context(
    session: AsyncSession,
    *,
    room_id: uuid.UUID,
    reply_to_id: uuid.UUID | None,
    thread_root_id: uuid.UUID | None,
) -> Message | None:
    """Validate the thread root and the reply target (SPEC §5.2, §6). Returns the reply target."""
    if thread_root_id is not None:
        root = await session.scalar(
            not_deleted(
                select(Message).where(Message.id == thread_root_id, Message.room_id == room_id),
                Message,
            )
        )
        if root is None:
            raise MessageError("thread_root_not_found", "thread root not found in this room")
        if root.thread_root_id is not None:
            raise MessageError("invalid_thread", "threads are one level deep")
    if reply_to_id is None:
        return None
    target = await session.scalar(
        not_deleted(
            select(Message).where(Message.id == reply_to_id, Message.room_id == room_id), Message
        )
    )
    if target is None:
        raise MessageError("reply_not_found", "reply target not found in this room")
    if thread_root_id is None:
        same_context = target.thread_root_id is None
    else:
        same_context = target.id == thread_root_id or target.thread_root_id == thread_root_id
    if not same_context:
        raise MessageError("invalid_reply", "reply target is in a different context")
    return target


async def insert_message(
    session: AsyncSession,
    cipher: MessageCipher,
    *,
    room_id: uuid.UUID,
    text: str,
    sender_id: uuid.UUID | None,
    sender_type: str,
    message_type: str,
    reply_to_id: uuid.UUID | None = None,
    thread_root_id: uuid.UUID | None = None,
) -> Message:
    """INSERT ... RETURNING. The caller owns the transaction."""
    stmt = (
        insert(Message)
        .values(
            room_id=room_id,
            sender_id=sender_id,
            sender_type=sender_type,
            message_type=message_type,
            reply_to_message_id=reply_to_id,
            thread_root_id=thread_root_id,
            **encrypt_for_room(cipher, room_id, text),
        )
        .returning(Message)
    )
    return (await session.scalars(stmt)).one()


async def send_message(
    session: AsyncSession,
    cipher: MessageCipher,
    *,
    room_id: uuid.UUID,
    user_id: uuid.UUID,
    text: str,
    reply_to_id: uuid.UUID | None = None,
    thread_root_id: uuid.UUID | None = None,
) -> dict[str, Any]:
    """Insert a user text message and commit. Returns the serialized message."""
    validate_text(text)
    target = await check_context(
        session, room_id=room_id, reply_to_id=reply_to_id, thread_root_id=thread_root_id
    )
    msg = await insert_message(
        session,
        cipher,
        room_id=room_id,
        text=text,
        sender_id=user_id,
        sender_type="user",
        message_type="text",
        reply_to_id=reply_to_id,
        thread_root_id=thread_root_id,
    )
    await session.commit()
    return serialize(cipher, msg, target)


async def delete_message(
    session: AsyncSession, *, room_id: uuid.UUID, user_id: uuid.UUID, message_id: uuid.UUID
) -> uuid.UUID | None:
    """Author-only soft delete of a user message. Raises MessageError.
    Returns the message's thread_root_id, so the caller can send `thread.updated`."""
    stmt = not_deleted(
        select(Message).where(Message.id == message_id, Message.room_id == room_id), Message
    )
    msg = await session.scalar(stmt)
    if msg is None:
        raise MessageError("not_found", "message not found")
    if msg.sender_type != "user" or msg.sender_id != user_id:
        raise MessageError("forbidden", "you can only delete your own messages")
    thread_root_id = msg.thread_root_id
    result = await session.execute(soft_delete(Message, Message.id == message_id))
    await session.commit()
    if result.rowcount == 0:  # raced with another delete
        raise MessageError("not_found", "message not found")
    return thread_root_id


# ---------------------------------------------------------------- queries
@dataclass(slots=True)
class Page:
    items: list[dict[str, Any]]
    next_cursor: str | None


@dataclass(slots=True)
class ThreadPage:
    root: dict[str, Any]
    items: list[dict[str, Any]]
    next_cursor: str | None


async def reactions_for(
    session: AsyncSession, message_ids: list[uuid.UUID]
) -> dict[uuid.UUID, list[dict[str, Any]]]:
    """Aggregated reactions: {message_id: [{emoji, count, user_ids}]}, emoji in first-use order."""
    if not message_ids:
        return {}
    rows = await session.execute(
        not_deleted(
            select(MessageReaction.message_id, MessageReaction.emoji, MessageReaction.user_id)
            .where(MessageReaction.message_id.in_(message_ids))
            .order_by(MessageReaction.created_at, MessageReaction.user_id),
            MessageReaction,
        )
    )
    grouped: dict[uuid.UUID, dict[str, list[str]]] = {}
    for mid, emoji, uid in rows.all():
        grouped.setdefault(mid, {}).setdefault(emoji, []).append(str(uid))
    return {
        mid: [{"emoji": e, "count": len(u), "user_ids": u} for e, u in by_emoji.items()]
        for mid, by_emoji in grouped.items()
    }


async def thread_summaries(
    session: AsyncSession, room_id: uuid.UUID, root_ids: list[uuid.UUID]
) -> dict[uuid.UUID, dict[str, Any]]:
    """{root_id: {reply_count, last_reply_at, participant_ids[<=3]}} for roots that have replies.
    Participants are ordered by their first reply."""
    if not root_ids:
        return {}
    base = (Message.room_id == room_id, Message.thread_root_id.in_(root_ids))
    counts = await session.execute(
        not_deleted(
            select(Message.thread_root_id, func.count(), func.max(Message.created_at))
            .where(*base)
            .group_by(Message.thread_root_id),
            Message,
        )
    )
    out: dict[uuid.UUID, dict[str, Any]] = {
        root: {"reply_count": n, "last_reply_at": _iso(last), "participant_ids": []}
        for root, n, last in counts.all()
    }
    first_reply = func.min(Message.created_at)
    people = await session.execute(
        not_deleted(
            select(Message.thread_root_id, Message.sender_id, first_reply)
            .where(*base, Message.sender_id.is_not(None))
            .group_by(Message.thread_root_id, Message.sender_id)
            .order_by(Message.thread_root_id, first_reply),
            Message,
        )
    )
    for root, sender, _ in people.all():
        ids = out[root]["participant_ids"]
        if len(ids) < MAX_THREAD_PARTICIPANTS:
            ids.append(str(sender))
    return out


async def thread_summary(
    session: AsyncSession, room_id: uuid.UUID, root_id: uuid.UUID
) -> dict[str, Any]:
    """Payload for the `thread.updated` event."""
    s = (await thread_summaries(session, room_id, [root_id])).get(root_id)
    return {
        "root_id": str(root_id),
        "reply_count": s["reply_count"] if s else 0,
        "last_reply_at": s["last_reply_at"] if s else None,
    }


async def _serialize_rows(
    session: AsyncSession,
    cipher: MessageCipher,
    room_id: uuid.UUID,
    rows: list[Message],
    *,
    with_threads: bool,
) -> list[dict[str, Any]]:
    ids = [m.id for m in rows]
    targets = await _load_reply_targets(
        session, room_id, {m.reply_to_message_id for m in rows if m.reply_to_message_id}
    )
    reactions = await reactions_for(session, ids)
    threads = await thread_summaries(session, room_id, ids) if with_threads else {}
    return [
        serialize(
            cipher,
            m,
            targets.get(m.reply_to_message_id),
            thread=threads.get(m.id),
            reactions=reactions.get(m.id),
        )
        for m in rows
    ]


async def list_history(
    session: AsyncSession,
    cipher: MessageCipher,
    *,
    room_id: uuid.UUID,
    before: str | None = None,
    limit: int = DEFAULT_PAGE,
) -> Page:
    """Main-chat history, newest first. Keyset pagination on (created_at, id) DESC, which matches
    idx_messages_room_created_id. Thread roots carry a `thread` summary."""
    limit = max(1, min(limit, MAX_PAGE))
    stmt = not_deleted(
        select(Message).where(Message.room_id == room_id, Message.thread_root_id.is_(None)),
        Message,
    )
    if before:
        c = decode_cursor(before)
        stmt = stmt.where(tuple_(Message.created_at, Message.id) < tuple_(c.created_at, c.id))
    stmt = stmt.order_by(Message.created_at.desc(), Message.id.desc()).limit(limit + 1)
    rows = list(await session.scalars(stmt))
    has_more = len(rows) > limit
    rows = rows[:limit]
    items = await _serialize_rows(session, cipher, room_id, rows, with_threads=True)
    next_cursor = encode_cursor(rows[-1].created_at, rows[-1].id) if has_more else None
    return Page(items, next_cursor)


async def list_thread(
    session: AsyncSession,
    cipher: MessageCipher,
    *,
    room_id: uuid.UUID,
    root_id: uuid.UUID,
    after: str | None = None,
    limit: int = DEFAULT_PAGE,
    replies_on_root_delete: str = "keep",
) -> ThreadPage:
    """Thread replies, oldest first, keyset on (created_at, id) ASC.

    Deleted root (SPEC §11.3): "keep" -> replies stay readable and the root is an
    `{id, deleted: true}` stub; "hide" -> the whole thread is gone (MessageError not_found).
    """
    limit = max(1, min(limit, MAX_PAGE))
    # Deliberately not filtered by is_deleted: we need to know whether the root existed.
    root = await session.scalar(
        select(Message).where(
            Message.id == root_id, Message.room_id == room_id, Message.thread_root_id.is_(None)
        )
    )
    if root is None or (root.is_deleted and replies_on_root_delete != "keep"):
        raise MessageError("not_found", "thread not found")
    stmt = not_deleted(
        select(Message).where(Message.room_id == room_id, Message.thread_root_id == root_id),
        Message,
    )
    if after:
        c = decode_cursor(after)
        stmt = stmt.where(tuple_(Message.created_at, Message.id) > tuple_(c.created_at, c.id))
    stmt = stmt.order_by(Message.created_at, Message.id).limit(limit + 1)
    rows = list(await session.scalars(stmt))
    has_more = len(rows) > limit
    rows = rows[:limit]
    items = await _serialize_rows(session, cipher, room_id, rows, with_threads=False)
    if root.is_deleted:
        root_out: dict[str, Any] = {"id": str(root.id), "deleted": True}
    else:
        root_out = (await _serialize_rows(session, cipher, room_id, [root], with_threads=True))[0]
        root_out["deleted"] = False
    next_cursor = encode_cursor(rows[-1].created_at, rows[-1].id) if has_more else None
    return ThreadPage(root_out, items, next_cursor)
