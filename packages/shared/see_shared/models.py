"""Table references for queries. Source of truth for the schema: db/schema.sql.

Only the columns the services currently need are declared; extend as features land.
"""
from __future__ import annotations

from sqlalchemy import Boolean, Column, DateTime, LargeBinary, MetaData, String, Table
from sqlalchemy.dialects.postgresql import UUID

metadata = MetaData()

chat_rooms = Table(
    "chat_rooms", metadata,
    Column("id", UUID(as_uuid=True), primary_key=True),
    Column("group_id", UUID(as_uuid=True), nullable=False),
    Column("ai_enabled", Boolean, nullable=False),
    Column("is_deleted", Boolean, nullable=False),
    Column("created_at", DateTime(timezone=True)),
)

group_members = Table(
    "group_members", metadata,
    Column("group_id", UUID(as_uuid=True), primary_key=True),
    Column("user_id", UUID(as_uuid=True), primary_key=True),
    Column("consent_status", String(20)),
    Column("member_status", String(20)),
    Column("last_read_message_id", UUID(as_uuid=True)),
    Column("last_read_at", DateTime(timezone=True)),
    Column("is_deleted", Boolean, nullable=False),
)

messages = Table(
    "messages", metadata,
    Column("id", UUID(as_uuid=True), primary_key=True),
    Column("room_id", UUID(as_uuid=True), nullable=False),
    Column("sender_id", UUID(as_uuid=True)),
    Column("sender_type", String(20), nullable=False),
    Column("reply_to_message_id", UUID(as_uuid=True)),
    Column("message_type", String(20), nullable=False),
    Column("body_encrypted", LargeBinary, nullable=False),
    Column("encryption_iv", LargeBinary),
    Column("encryption_tag", LargeBinary),
    Column("is_deleted", Boolean, nullable=False),
    Column("deleted_at", DateTime(timezone=True)),
    Column("created_at", DateTime(timezone=True)),
    Column("edited_at", DateTime(timezone=True)),
)

match_groups = Table(
    "match_groups", metadata,
    Column("id", UUID(as_uuid=True), primary_key=True),
    Column("status", String(20)),
    Column("is_deleted", Boolean, nullable=False),
)
