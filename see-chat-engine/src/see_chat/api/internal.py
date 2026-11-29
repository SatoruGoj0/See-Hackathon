"""Internal service-to-service API (SPEC §7.2). nginx restricts these paths to the backend's IP;
this module verifies the HMAC on top of that."""
from __future__ import annotations

import logging
import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from see_chat.api.deps import cipher, db_session
from see_chat.crypto import MessageCipher
from see_chat.services import rooms

log = logging.getLogger(__name__)
router = APIRouter(prefix="/internal", tags=["internal"])


class CreateRoomIn(BaseModel):
    group_id: uuid.UUID


async def verified_body(request: Request) -> bytes:
    settings = request.app.state.settings
    secret = settings.internal_api_secret
    if not secret:
        raise HTTPException(503, "internal API is not configured")
    body = await request.body()
    ok = rooms.verify_hmac(
        secret,
        request.headers.get("x-see-timestamp"),
        body,
        request.headers.get("x-see-signature"),
        max_skew_s=settings.internal_max_skew_s,
    )
    if not ok:
        log.warning("internal request rejected: bad signature or timestamp")
        raise HTTPException(401, "invalid signature")
    return body


@router.post("/rooms")
async def create_room(
    request: Request,
    body: Annotated[bytes, Depends(verified_body)],
    session: Annotated[AsyncSession, Depends(db_session)],
    c: Annotated[MessageCipher, Depends(cipher)],
) -> dict:
    try:
        payload = CreateRoomIn.model_validate_json(body)
    except ValidationError:
        raise HTTPException(422, "body must be {\"group_id\": <uuid>}") from None
    try:
        result = await rooms.create_room(session, c, payload.group_id)
    except rooms.GroupNotFound:
        raise HTTPException(404, "group not found") from None
    except rooms.GroupNotActive:
        raise HTTPException(409, "group is not active") from None
    if result.created:
        log.info("room %s created for group %s", result.room_id, payload.group_id)
        try:
            await request.app.state.jobs.enqueue_icebreaker(result.room_id)
        except Exception:
            log.exception("failed to enqueue icebreaker for room %s", result.room_id)
    return {"room_id": str(result.room_id), "created": result.created}
