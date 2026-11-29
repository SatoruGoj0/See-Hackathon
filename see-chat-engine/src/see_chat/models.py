"""ORM mappings for the tables the chat service uses.

Mirrors See-Hackathon/migrations/0001_initial_schema.sql. That repo owns the schema; this module
only describes it. Never call metadata.create_all(). When the schema changes there, update here.
Server-side defaults (gen_random_uuid(), NOW(), FALSE) are declared as server_default so INSERTs
can omit them.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    LargeBinary,
    String,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

TS = DateTime(timezone=True)
NOW = text("NOW()")
FALSE = text("FALSE")
GEN_UUID = text("gen_random_uuid()")


class Base(DeclarativeBase):
    pass


def _uuid_pk() -> Mapped[uuid.UUID]:
    return mapped_column(UUID(as_uuid=True), primary_key=True, server_default=GEN_UUID)


def _is_deleted() -> Mapped[bool]:
    return mapped_column(Boolean, nullable=False, server_default=FALSE)


class User(Base):
    """Read-mostly for chat (display names, membership checks). Never expose password_hash."""

    __tablename__ = "users"

    id: Mapped[uuid.UUID] = _uuid_pk()
    email: Mapped[str] = mapped_column(Text, unique=True)
    password_hash: Mapped[str] = mapped_column(Text)
    display_name: Mapped[str] = mapped_column(Text)
    birth_date: Mapped[date] = mapped_column(Date)
    bio_encrypted: Mapped[bytes | None] = mapped_column(LargeBinary)
    city: Mapped[str | None] = mapped_column(Text)
    country: Mapped[str | None] = mapped_column(Text)
    latitude: Mapped[float | None] = mapped_column(Float)
    longitude: Mapped[float | None] = mapped_column(Float)
    location_updated_at: Mapped[datetime | None] = mapped_column(TS)
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=text("TRUE"))
    is_deleted: Mapped[bool] = _is_deleted()
    deleted_at: Mapped[datetime | None] = mapped_column(TS)
    last_seen_at: Mapped[datetime | None] = mapped_column(TS)
    created_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)
    updated_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)


class MatchGroup(Base):
    __tablename__ = "match_groups"

    id: Mapped[uuid.UUID] = _uuid_pk()
    topic_id: Mapped[int | None] = mapped_column(Integer)  # FK interests(id), not mapped here
    goal_type: Mapped[str | None] = mapped_column(String(50))
    meetup_location_name: Mapped[str | None] = mapped_column(Text)
    meetup_lat: Mapped[float | None] = mapped_column(Float)
    meetup_lng: Mapped[float | None] = mapped_column(Float)
    meetup_scheduled_at: Mapped[datetime | None] = mapped_column(TS)
    # 'pending_consent' | 'active' | 'dissolved' | 'completed'
    status: Mapped[str] = mapped_column(String(20), server_default=text("'pending_consent'"))
    ai_icebreaker_sent: Mapped[bool] = mapped_column(Boolean, server_default=FALSE)
    is_deleted: Mapped[bool] = _is_deleted()
    created_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)


class GroupMember(Base):
    __tablename__ = "group_members"

    group_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("match_groups.id"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    request_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))  # FK match_requests
    role: Mapped[str] = mapped_column(String(20), server_default=text("'member'"))
    # 'pending' | 'accepted' | 'declined'
    consent_status: Mapped[str] = mapped_column(String(20), server_default=text("'pending'"))
    consented_at: Mapped[datetime | None] = mapped_column(TS)
    # 'active' | 'left' | 'removed' | 'archived'
    member_status: Mapped[str] = mapped_column(String(20), server_default=text("'active'"))
    last_read_message_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    last_read_at: Mapped[datetime | None] = mapped_column(TS)
    is_deleted: Mapped[bool] = _is_deleted()
    joined_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)
    left_at: Mapped[datetime | None] = mapped_column(TS)


class ChatRoom(Base):
    __tablename__ = "chat_rooms"

    id: Mapped[uuid.UUID] = _uuid_pk()
    group_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("match_groups.id"), unique=True)
    ai_enabled: Mapped[bool] = mapped_column(Boolean, server_default=text("TRUE"))
    is_deleted: Mapped[bool] = _is_deleted()
    created_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)


class Message(Base):
    __tablename__ = "messages"

    id: Mapped[uuid.UUID] = _uuid_pk()
    room_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("chat_rooms.id"))
    sender_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))  # NULL for ai/system
    # 'user' | 'ai_agent' | 'system'
    sender_type: Mapped[str] = mapped_column(String(20), server_default=text("'user'"))
    reply_to_message_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("messages.id"))
    # Migration 0002: NULL = main chat; else the main-chat root of a one-level thread.
    thread_root_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("messages.id"))
    # 'text' | 'icebreaker' | 'meetup_proposal' | 'system'
    message_type: Mapped[str] = mapped_column(String(20), server_default=text("'text'"))
    body_encrypted: Mapped[bytes] = mapped_column(LargeBinary)
    encryption_iv: Mapped[bytes | None] = mapped_column(LargeBinary)
    encryption_tag: Mapped[bytes | None] = mapped_column(LargeBinary)
    is_deleted: Mapped[bool] = _is_deleted()
    deleted_at: Mapped[datetime | None] = mapped_column(TS)
    created_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)
    edited_at: Mapped[datetime | None] = mapped_column(TS)


class RoomAiState(Base):
    __tablename__ = "room_ai_states"

    room_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("chat_rooms.id"), primary_key=True)
    first_prompt_sent: Mapped[bool] = mapped_column(Boolean, server_default=FALSE)
    last_ai_message_at: Mapped[datetime | None] = mapped_column(TS)
    # 'icebreaker' | 'warm_up' | 'meetup_prompt' | 'idle'
    conversation_stage: Mapped[str] = mapped_column(String(32), server_default=text("'icebreaker'"))
    is_deleted: Mapped[bool] = _is_deleted()
    updated_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)


class MessageReaction(Base):
    __tablename__ = "message_reactions"

    message_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("messages.id"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    emoji: Mapped[str] = mapped_column(String(32), primary_key=True)
    is_deleted: Mapped[bool] = _is_deleted()
    created_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)


class MessageReadReceipt(Base):
    __tablename__ = "message_read_receipts"

    message_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("messages.id"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    is_deleted: Mapped[bool] = _is_deleted()
    read_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)


class Interest(Base):
    """Read-only: group topic label for the AI context (match_groups.topic_id)."""

    __tablename__ = "interests"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    label: Mapped[str] = mapped_column(Text)
    is_deleted: Mapped[bool] = _is_deleted()


class UserLanguage(Base):
    """Read-only: languages a user speaks, used to pick the AI's language."""

    __tablename__ = "user_languages"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    language_code: Mapped[str] = mapped_column(String(16), primary_key=True)
    is_deleted: Mapped[bool] = _is_deleted()


__all__ = [
    "Base",
    "ChatRoom",
    "GroupMember",
    "Interest",
    "MatchGroup",
    "Message",
    "MessageReaction",
    "MessageReadReceipt",
    "RoomAiState",
    "User",
    "UserLanguage",
]
