"""Membership rule (SPEC §4): the room is not deleted, its group is not deleted, and the user is in
group_members with consent_status='accepted', member_status='active', is_deleted=false.

Assumption (SPEC §11.4): a member who left, or a dissolved group via member_status changes, simply
fails this check, so the room is closed for them (4403 / 403).
"""
from __future__ import annotations

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from see_chat.db import not_deleted
from see_chat.models import ChatRoom, GroupMember, MatchGroup


class NotMember(Exception):
    pass


def member_rooms_stmt(user_id: uuid.UUID):
    """SELECT ChatRoom rows the user may access."""
    stmt = (
        select(ChatRoom)
        .join(MatchGroup, MatchGroup.id == ChatRoom.group_id)
        .join(GroupMember, GroupMember.group_id == ChatRoom.group_id)
        .where(
            GroupMember.user_id == user_id,
            GroupMember.consent_status == "accepted",
            GroupMember.member_status == "active",
        )
    )
    return not_deleted(stmt, ChatRoom, MatchGroup, GroupMember)


async def is_member(session: AsyncSession, room_id: uuid.UUID, user_id: uuid.UUID) -> bool:
    stmt = member_rooms_stmt(user_id).where(ChatRoom.id == room_id).limit(1)
    return (await session.execute(stmt)).first() is not None


async def require_member(session: AsyncSession, room_id: uuid.UUID, user_id: uuid.UUID) -> None:
    if not await is_member(session, room_id, user_id):
        raise NotMember
