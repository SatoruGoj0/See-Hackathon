"""App factory and entrypoint."""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI

from see_chat import __version__, logging_filters
from see_chat.ai.agent import AiAgent
from see_chat.ai.client import GeminiClient, LlmClient
from see_chat.ai.worker import AiWorker
from see_chat.api import health, internal, rooms, ws
from see_chat.auth import build_authenticator
from see_chat.config import Settings, get_settings
from see_chat.crypto import MessageCipher
from see_chat.db import Database
from see_chat.realtime.manager import InMemoryConnectionManager
from see_chat.services.messages import NoopMessageHooks
from see_chat.services.rooms import NoopJobQueue

log = logging.getLogger(__name__)


def create_app(settings: Settings | None = None, *, llm: LlmClient | None = None) -> FastAPI:
    """`llm` overrides the Gemini client (tests). The AI runs only with AI_ENABLED=true and either
    GEMINI_API_KEY or an injected client, and only when ENCRYPTION_KEY is configured."""
    settings = settings or get_settings()
    logging.basicConfig(level=settings.log_level.upper(),
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging_filters.install()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        # The engine connects lazily, so the service starts even if the DB is unreachable
        # (/health/db reports it).
        logging_filters.install()  # uvicorn configures its handlers after create_app
        app.state.settings = settings
        app.state.db = Database(settings)
        app.state.authenticator = build_authenticator(settings)
        app.state.cipher = MessageCipher(settings.encryption_key) if settings.encryption_key else None
        if app.state.cipher is None:
            log.warning("ENCRYPTION_KEY is not set: message endpoints will return 503")
        app.state.connections = InMemoryConnectionManager()
        app.state.jobs = NoopJobQueue()
        app.state.message_hooks = NoopMessageHooks()
        app.state.ai_worker = None
        client = llm
        if client is None and settings.ai_enabled and settings.gemini_api_key:
            client = GeminiClient(
                settings.gemini_api_key,
                settings.gemini_model,
                timeout_s=settings.ai_request_timeout_s,
            )
        if settings.ai_enabled and client is not None and app.state.cipher is not None:
            worker = AiWorker(
                AiAgent(app.state, client, settings), scan_interval_s=settings.ai_scan_interval_s
            )
            worker.start()
            app.state.ai_worker = app.state.jobs = app.state.message_hooks = worker
            log.info("AI agent enabled (model %s)", settings.gemini_model)
        else:
            log.info("AI agent disabled")
        try:
            yield
        finally:
            if app.state.ai_worker is not None:
                await app.state.ai_worker.stop()
            await app.state.db.dispose()

    app = FastAPI(title="SEE chat", version=__version__, lifespan=lifespan,
                  docs_url=None, redoc_url=None, openapi_url=None)
    app.include_router(health.router)
    app.include_router(rooms.router)
    app.include_router(internal.router)
    app.include_router(ws.router)
    return app


def run() -> None:
    settings = get_settings()
    uvicorn.run(
        create_app(settings),
        host=settings.host,
        port=settings.port,
        log_level=settings.log_level.lower(),
        proxy_headers=True,
        forwarded_allow_ips="127.0.0.1",
        # Hard transport cap; the app answers frames over WS_MAX_FRAME_BYTES with an error.
        ws_max_size=max(settings.ws_max_frame_bytes * 4, 64 * 1024),
        ws_ping_interval=None,  # app-level ping/pong per SPEC §7.3
    )
