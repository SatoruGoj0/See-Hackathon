from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException, Request

from see_chat import __version__

log = logging.getLogger(__name__)
router = APIRouter(tags=["health"])


@router.get("/health")
async def health() -> dict:
    """Liveness. Doesn't touch the DB."""
    return {"service": "see-chat", "status": "ok", "version": __version__}


@router.get("/health/db")
async def health_db(request: Request) -> dict:
    """Readiness: runs SELECT 1 against the DB server."""
    try:
        await request.app.state.db.ping()
    except Exception as exc:  # noqa: BLE001
        log.warning("db health check failed: %r", exc)
        raise HTTPException(503, f"database unavailable: {type(exc).__name__}") from None
    return {"database": "ok"}
