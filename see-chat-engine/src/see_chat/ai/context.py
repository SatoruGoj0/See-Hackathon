"""What the AI is allowed to see (SPEC §8): topic label, goal type, language, members'
display names and the decrypted text of recent messages.

Privacy: email, birth date, location and bio are never read here. (The DB role `see_chat` can't
read those columns anyway; only `users.id` and `users.display_name` are selected.)
"""
from __future__ import annotations

import uuid
from collections import Counter
from dataclasses import dataclass, field

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from see_chat.crypto import MessageCipher
from see_chat.db import not_deleted
from see_chat.models import (
    ChatRoom,
    GroupMember,
    Interest,
    MatchGroup,
    Message,
    RoomAiState,
    User,
    UserLanguage,
)
from see_chat.services.messages import decrypt_message

AI_NAME = "AI"


@dataclass(slots=True)
class RoomContext:
    room_id: uuid.UUID
    group_id: uuid.UUID
    topic_id: int | None
    ai_enabled: bool
    stage: str
    first_prompt_sent: bool
    goal_type: str | None = None
    topic: str | None = None
    language: str | None = None  # None: use the language of the recent messages
    members: list[str] = field(default_factory=list)
    transcript: list[tuple[str, str]] = field(default_factory=list)  # (display_name, text)
    thread_root_id: uuid.UUID | None = None


def pick_language(member_langs: dict[uuid.UUID, set[str]]) -> str | None:
    """Most common language spoken by at least two members; ties -> alphabetical (stable)."""
    counts = Counter(code for langs in member_langs.values() for code in langs)
    shared = [(n, code) for code, n in counts.items() if n >= 2]
    if not shared:
        return None
    best = max(n for n, _ in shared)
    return min(code for n, code in shared if n == best)


async def load_room(session: AsyncSession, room_id: uuid.UUID) -> RoomContext | None:
    """Room + AI state + group basics, or None if the room/state is gone or the group is not
    active (dissolved/completed groups get no AI)."""
    row = (
        await session.execute(
            not_deleted(
                select(ChatRoom, MatchGroup, RoomAiState)
                .join(MatchGroup, MatchGroup.id == ChatRoom.group_id)
                .join(RoomAiState, RoomAiState.room_id == ChatRoom.id)
                .where(ChatRoom.id == room_id, MatchGroup.status == "active"),
                ChatRoom,
                MatchGroup,
                RoomAiState,
            )
        )
    ).first()
    if row is None:
        return None
    room, group, state = row
    return RoomContext(
        room_id=room_id,
        group_id=group.id,
        topic_id=group.topic_id,
        ai_enabled=bool(room.ai_enabled),
        stage=state.conversation_stage,
        first_prompt_sent=bool(state.first_prompt_sent),
        goal_type=group.goal_type,
    )


async def build_context(
    session: AsyncSession,
    cipher: MessageCipher,
    ctx: RoomContext,
    *,
    thread_root_id: uuid.UUID | None = None,
    history: int = 30,
) -> RoomContext:
    """Fill topic, members, language and the recent transcript (main chat, or one thread)."""
    ctx.thread_root_id = thread_root_id
    if ctx.topic_id is not None:
        ctx.topic = await session.scalar(
            not_deleted(select(Interest.label).where(Interest.id == ctx.topic_id), Interest)
        )

    members = (
        await session.execute(
            not_deleted(
                select(User.id, User.display_name)
                .join(GroupMember, GroupMember.user_id == User.id)
                .where(
                    GroupMember.group_id == ctx.group_id,
                    GroupMember.consent_status == "accepted",
                    GroupMember.member_status == "active",
                )
                .order_by(GroupMember.joined_at),
                GroupMember,
                User,
            )
        )
    ).all()
    names = {uid: name for uid, name in members}
    ctx.members = [name for _, name in members]

    langs: dict[uuid.UUID, set[str]] = {}
    if names:
        rows = await session.execute(
            not_deleted(
                select(UserLanguage.user_id, UserLanguage.language_code).where(
                    UserLanguage.user_id.in_(names)
                ),
                UserLanguage,
            )
        )
        for uid, code in rows.all():
            langs.setdefault(uid, set()).add(code)
    ctx.language = pick_language(langs)

    where = (
        or_(Message.id == thread_root_id, Message.thread_root_id == thread_root_id)
        if thread_root_id
        else Message.thread_root_id.is_(None)
    )
    recent = list(
        await session.scalars(
            not_deleted(
                select(Message)
                .where(Message.room_id == ctx.room_id, where, Message.sender_type != "system")
                .order_by(Message.created_at.desc(), Message.id.desc())
                .limit(history),
                Message,
            )
        )
    )
    recent.reverse()

    # Authors who have since left the group still get their display name.
    missing = {m.sender_id for m in recent if m.sender_id and m.sender_id not in names}
    if missing:
        rows = await session.execute(
            select(User.id, User.display_name).where(User.id.in_(missing))
        )
        names.update({uid: name for uid, name in rows.all()})

    ctx.transcript = []
    for m in recent:
        text = decrypt_message(cipher, m)
        if text is None:
            continue
        who = AI_NAME if m.sender_type == "ai_agent" else names.get(m.sender_id, "member")
        ctx.transcript.append((who, text))
    return ctx
