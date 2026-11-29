"""Reactions (SPEC §5.3): one row per (message, user, emoji); add = upsert, remove = soft delete."""
from __future__ import annotations

import unicodedata
import uuid
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from see_chat.db import not_deleted
from see_chat.models import Message, MessageReaction
from see_chat.services.messages import MessageError

MAX_EMOJI_LEN = 32
MAX_DISTINCT_EMOJI = 20


def validate_emoji(emoji: str) -> str:
    if not isinstance(emoji, str) or not emoji or emoji != emoji.strip():
        raise MessageError("bad_emoji", "emoji is empty or padded")
    if len(emoji) > MAX_EMOJI_LEN:
        raise MessageError("bad_emoji", f"emoji exceeds {MAX_EMOJI_LEN} characters")
    if any(c.isspace() or unicodedata.category(c) == "Cc" for c in emoji):
        raise MessageError("bad_emoji", "emoji contains whitespace or control characters")
    return emoji


async def _lock_message(session: AsyncSession, room_id: uuid.UUID, message_id: uuid.UUID) -> None:
    # FOR UPDATE serializes concurrent adds on the same message so the 20-emoji cap holds.
    # (see_chat has column-level UPDATE on messages, which is enough for a row lock.)
    found = await session.scalar(
        not_deleted(
            select(Message.id).where(Message.id == message_id, Message.room_id == room_id),
            Message,
        ).with_for_update()
    )
    if found is None:
        raise MessageError("not_found", "message not found")


async def reaction_state(
    session: AsyncSession, message_id: uuid.UUID, emoji: str
) -> dict[str, Any]:
    """Payload for `reaction.updated`."""
    users = list(
        await session.scalars(
            not_deleted(
                select(MessageReaction.user_id)
                .where(MessageReaction.message_id == message_id, MessageReaction.emoji == emoji)
                .order_by(MessageReaction.created_at, MessageReaction.user_id),
                MessageReaction,
            )
        )
    )
    return {
        "message_id": str(message_id),
        "emoji": emoji,
        "count": len(users),
        "user_ids": [str(u) for u in users],
    }


async def add_reaction(
    session: AsyncSession,
    *,
    room_id: uuid.UUID,
    user_id: uuid.UUID,
    message_id: uuid.UUID,
    emoji: str,
) -> dict[str, Any]:
    validate_emoji(emoji)
    try:
        await _lock_message(session, room_id, message_id)
        present = set(
            await session.scalars(
                not_deleted(
                    select(MessageReaction.emoji)
                    .where(MessageReaction.message_id == message_id)
                    .distinct(),
                    MessageReaction,
                )
            )
        )
        if emoji not in present and len(present) >= MAX_DISTINCT_EMOJI:
            raise MessageError(
                "too_many_reactions", f"at most {MAX_DISTINCT_EMOJI} different emoji per message"
            )
        stmt = pg_insert(MessageReaction).values(
            message_id=message_id, user_id=user_id, emoji=emoji
        )
        await session.execute(
            stmt.on_conflict_do_update(
                index_elements=[
                    MessageReaction.message_id,
                    MessageReaction.user_id,
                    MessageReaction.emoji,
                ],
                # Re-adding moves the user to the end of the list, like a fresh reaction.
                set_={"is_deleted": False, "created_at": func.now()},
                where=MessageReaction.is_deleted.is_(True),
            )
        )
        state = await reaction_state(session, message_id, emoji)
        await session.commit()
        return state
    except BaseException:
        await session.rollback()
        raise


async def remove_reaction(
    session: AsyncSession,
    *,
    room_id: uuid.UUID,
    user_id: uuid.UUID,
    message_id: uuid.UUID,
    emoji: str,
) -> dict[str, Any]:
    validate_emoji(emoji)
    try:
        await _lock_message(session, room_id, message_id)
        await session.execute(
            update(MessageReaction)
            .where(
                MessageReaction.message_id == message_id,
                MessageReaction.user_id == user_id,
                MessageReaction.emoji == emoji,
                MessageReaction.is_deleted.is_(False),
            )
            .values(is_deleted=True)
        )
        state = await reaction_state(session, message_id, emoji)
        await session.commit()
        return state
    except BaseException:
        await session.rollback()
        raise
