"""Async SQLAlchemy engine/session and the soft-delete conventions.

Rules (the DB role `see_chat` has SELECT/INSERT/UPDATE only, no DELETE):
  * Never hard-delete. Use `soft_delete(...)`.
  * Every read filters soft-deleted rows. Use `not_deleted(...)`.
  * This service never creates or alters the schema (no metadata.create_all, no migrations).
"""
from __future__ import annotations

from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import Select, Update, text, update
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from see_chat.config import Settings


class Database:
    """Owns the engine and session factory; one instance per process (on app.state.db)."""

    def __init__(self, settings: Settings) -> None:
        self.engine: AsyncEngine = create_async_engine(
            settings.database_url,
            pool_pre_ping=True,
            pool_size=settings.db_pool_size,
            max_overflow=settings.db_max_overflow,
        )
        self.sessionmaker = async_sessionmaker(self.engine, expire_on_commit=False)

    async def session(self) -> AsyncIterator[AsyncSession]:
        async with self.sessionmaker() as s:
            yield s

    async def ping(self) -> None:
        async with self.engine.connect() as conn:
            await conn.execute(text("SELECT 1"))

    async def dispose(self) -> None:
        await self.engine.dispose()


def not_deleted(stmt: Select[Any], *models: Any) -> Select[Any]:
    """Add `is_deleted = false` for each model/table involved in the query."""
    for m in models:
        stmt = stmt.where(m.is_deleted.is_(False))
    return stmt


def soft_delete(model: Any, *where: Any) -> Update:
    """Build an UPDATE that soft-deletes matching rows (sets deleted_at too when the table has it)."""
    values: dict[str, Any] = {"is_deleted": True}
    if hasattr(model, "deleted_at"):
        values["deleted_at"] = datetime.now(UTC)
    return update(model).where(*where, model.is_deleted.is_(False)).values(**values)
