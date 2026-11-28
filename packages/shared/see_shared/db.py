"""Async SQLAlchemy engine/session helpers and soft-delete conventions."""
from __future__ import annotations

from typing import Any

from sqlalchemy import Select, text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine


def make_engine(database_url: str) -> AsyncEngine:
    return create_async_engine(database_url, pool_pre_ping=True)


def make_sessionmaker(engine: AsyncEngine) -> async_sessionmaker:
    return async_sessionmaker(engine, expire_on_commit=False)


def not_deleted(stmt: Select[Any], *tables: Any) -> Select[Any]:
    """Filter out soft-deleted rows. Never hard-delete; set is_deleted = true instead."""
    for t in tables:
        stmt = stmt.where(t.c.is_deleted.is_(False))
    return stmt


async def ping(engine: AsyncEngine) -> bool:
    async with engine.connect() as conn:
        await conn.execute(text("SELECT 1"))
    return True
