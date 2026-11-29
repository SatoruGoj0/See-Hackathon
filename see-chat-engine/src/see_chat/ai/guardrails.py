"""AI guardrails (SPEC §8): quiet hours and per-room rate limits.

Counters are computed from `messages` (sender_type='ai_agent'), so they survive restarts and need
no extra columns.
"""
from __future__ import annotations

import re
import uuid
from datetime import UTC, datetime, timedelta, tzinfo

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from see_chat.db import not_deleted
from see_chat.models import Message

MENTION_RE = re.compile(r"(?<![\w@])@ai\b", re.IGNORECASE)


def mentions_ai(text: str | None) -> bool:
    return bool(text and MENTION_RE.search(text))


def quiet_hours(now: datetime, tz: tzinfo, start_hour: int = 0, end_hour: int = 8) -> bool:
    """True while local time is in [start_hour, end_hour). start == end disables quiet hours;
    a window may wrap midnight (e.g. 22 -> 7)."""
    if start_hour == end_hour:
        return False
    h = now.astimezone(tz).hour
    if start_hour < end_hour:
        return start_hour <= h < end_hour
    return h >= start_hour or h < end_hour


def local_midnight_utc(now: datetime, tz: tzinfo) -> datetime:
    local = now.astimezone(tz)
    return local.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(UTC)


async def rate_ok(
    session: AsyncSession,
    room_id: uuid.UUID,
    *,
    now: datetime,
    tz: tzinfo,
    max_per_minute: int,
    max_per_day: int,
) -> bool:
    """At most `max_per_minute` AI messages in the last 60 s and `max_per_day` since local
    midnight in the group's zone."""
    since_day = local_midnight_utc(now, tz)
    since_min = now - timedelta(seconds=60)
    ai = (Message.room_id == room_id, Message.sender_type == "ai_agent")
    stmt = not_deleted(
        select(
            func.count().filter(Message.created_at >= since_min),
            func.count().filter(Message.created_at >= since_day),
        ).where(*ai, Message.created_at >= min(since_day, since_min)),
        Message,
    )
    last_min, today = (await session.execute(stmt)).one()
    return last_min < max_per_minute and today < max_per_day
