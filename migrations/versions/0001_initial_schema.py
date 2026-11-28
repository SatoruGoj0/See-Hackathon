"""Initial SEE schema, loaded from db/schema.sql (the team's source of truth).

If a database was already created from db/schema.sql by hand, do NOT run
`alembic upgrade`. Mark it as applied instead: `alembic stamp 0001`.

Revision ID: 0001
Revises:
Create Date: 2026-11-28
"""
from pathlib import Path

from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

SCHEMA = Path(__file__).resolve().parents[2] / "db" / "schema.sql"

TABLES = [
    "message_read_receipts", "message_reactions", "room_ai_states", "messages", "chat_rooms",
    "group_members", "match_groups", "match_requests", "user_interests", "interests",
    "user_languages", "users",
]


def upgrade() -> None:
    op.execute(SCHEMA.read_text(encoding="utf-8"))


def downgrade() -> None:
    # Dev-only: drops the schema. Never run against production data.
    for t in TABLES:
        op.execute(f"DROP TABLE IF EXISTS {t}")
