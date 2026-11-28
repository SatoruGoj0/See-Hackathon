"""Chat service: group rooms over WebSocket. Runs standalone (e.g. on a VPS).

Only an echo WebSocket stub exists; auth, persistence, fan-out and AI agents come later.
"""
from __future__ import annotations

from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect

from see_shared.config import load_settings
from see_shared.db import make_engine, ping
from see_chat.config import Settings


def create_app(settings: Settings) -> FastAPI:
    engine = make_engine(settings.database_url)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        yield
        await engine.dispose()

    app = FastAPI(title="SEE chat", lifespan=lifespan)

    @app.get("/health")
    async def health() -> dict:
        return {"service": "chat", "status": "ok"}

    @app.get("/health/db")
    async def health_db() -> dict:
        try:
            await ping(engine)
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(503, f"database unavailable: {type(exc).__name__}") from None
        return {"database": "ok"}

    @app.websocket("/ws/rooms/{room_id}")
    async def room_ws(ws: WebSocket, room_id: str) -> None:
        # TODO: authenticate, check room membership, persist encrypted messages, broadcast.
        await ws.accept()
        try:
            while True:
                await ws.send_json({"room_id": room_id, "echo": await ws.receive_text()})
        except WebSocketDisconnect:
            pass

    return app


def run() -> None:
    settings = load_settings(Settings)
    uvicorn.run(create_app(settings), host=settings.host, port=settings.port,
                log_level=settings.log_level, proxy_headers=True)
