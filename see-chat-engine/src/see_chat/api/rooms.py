"""REST: rooms and history (SPEC §7.1). Membership is checked on every request; a non-member gets
403 whether or not the room exists (no enumeration)."""
from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy.ext.asyncio import AsyncSession

from see_chat.api.deps import cipher, db_session
from see_chat.auth import current_user
from see_chat.crypto import MessageCipher
from see_chat.services import messages, rooms
from see_chat.services.membership import is_member

router = APIRouter(prefix="/rooms", tags=["rooms"])

UserId = Annotated[uuid.UUID, Depends(current_user)]
Session = Annotated[AsyncSession, Depends(db_session)]
Cipher = Annotated[MessageCipher, Depends(cipher)]


async def _require_member(session: AsyncSession, room_id: uuid.UUID, user_id: uuid.UUID) -> None:
    if not await is_member(session, room_id, user_id):
        raise HTTPException(403, "not a member of this room")


@router.get("")
async def list_rooms(user_id: UserId, session: Session, c: Cipher) -> dict:
    return {"rooms": await rooms.list_my_rooms(session, c, user_id)}


@router.get("/{room_id}")
async def get_room(room_id: uuid.UUID, user_id: UserId, session: Session) -> dict:
    await _require_member(session, room_id, user_id)
    room = await rooms.get_room(session, room_id)
    if room is None:  # deleted between the two queries
        raise HTTPException(403, "not a member of this room")
    return room


@router.get("/{room_id}/messages")
async def get_messages(
    room_id: uuid.UUID,
    user_id: UserId,
    session: Session,
    c: Cipher,
    before: str | None = None,
    limit: Annotated[int, Query(ge=1, le=messages.MAX_PAGE)] = messages.DEFAULT_PAGE,
) -> dict:
    await _require_member(session, room_id, user_id)
    try:
        page = await messages.list_history(session, c, room_id=room_id, before=before, limit=limit)
    except messages.MessageError as exc:
        raise HTTPException(400, exc.detail or exc.code) from None
    return {"messages": page.items, "next_cursor": page.next_cursor}


@router.get("/{room_id}/threads/{root_id}/messages")
async def get_thread(
    request: Request,
    room_id: uuid.UUID,
    root_id: uuid.UUID,
    user_id: UserId,
    session: Session,
    c: Cipher,
    after: str | None = None,
    limit: Annotated[int, Query(ge=1, le=messages.MAX_PAGE)] = messages.DEFAULT_PAGE,
) -> dict:
    await _require_member(session, room_id, user_id)
    try:
        page = await messages.list_thread(
            session,
            c,
            room_id=room_id,
            root_id=root_id,
            after=after,
            limit=limit,
            replies_on_root_delete=request.app.state.settings.thread_replies_on_root_delete,
        )
    except messages.MessageError as exc:
        if exc.code == "not_found":
            raise HTTPException(404, "thread not found") from None
        raise HTTPException(400, exc.detail or exc.code) from None
    return {"root": page.root, "messages": page.items, "next_cursor": page.next_cursor}
