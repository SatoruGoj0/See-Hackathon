"""Shared FastAPI dependencies."""
from __future__ import annotations

from collections.abc import AsyncIterator

from fastapi import HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from see_chat.crypto import MessageCipher


async def db_session(request: Request) -> AsyncIterator[AsyncSession]:
    async with request.app.state.db.sessionmaker() as s:
        yield s


def cipher(request: Request) -> MessageCipher:
    c = request.app.state.cipher
    if c is None:
        raise HTTPException(503, "encryption is not configured")
    return c
