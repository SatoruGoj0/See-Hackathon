"""In-process AI execution (SPEC §8): one asyncio queue consumer plus a periodic silence scanner.

AiWorker implements both seams left by earlier phases:
  * services.rooms.JobQueue        -> enqueue_icebreaker()
  * services.messages.MessageHooks -> on_user_message()
Enqueueing never blocks the chat: a full queue drops the job with a warning.
"""
from __future__ import annotations

import asyncio
import contextlib
import logging
import uuid
from typing import Any

from see_chat.ai.agent import AiAgent, Job
from see_chat.ai.guardrails import mentions_ai

log = logging.getLogger(__name__)


class AiWorker:
    def __init__(self, agent: AiAgent, *, scan_interval_s: float, maxsize: int = 1000) -> None:
        self.agent = agent
        self._interval = scan_interval_s
        self._queue: asyncio.Queue[Job] = asyncio.Queue(maxsize=maxsize)
        self._tasks: list[asyncio.Task[None]] = []

    # ------------------------------------------------------------ lifecycle
    def start(self) -> None:
        self._tasks = [
            asyncio.create_task(self._consume(), name="ai-worker"),
            asyncio.create_task(self._scan_loop(), name="ai-silence-scanner"),
        ]

    async def stop(self) -> None:
        for t in self._tasks:
            t.cancel()
        for t in self._tasks:
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await t
        self._tasks = []

    async def drain(self) -> None:
        """Wait until every queued job has been processed (used by tests)."""
        await self._queue.join()

    # ------------------------------------------------------------ seams
    def submit(self, job: Job) -> None:
        try:
            self._queue.put_nowait(job)
        except asyncio.QueueFull:
            log.warning("AI queue full; dropped %s for room %s", job.kind, job.room_id)

    async def enqueue_icebreaker(self, room_id: uuid.UUID) -> None:
        self.submit(Job("icebreaker", room_id))

    async def on_user_message(self, room_id: uuid.UUID, message: dict[str, Any]) -> None:
        if message.get("sender_type") != "user":
            return
        root = message.get("thread_root_id")
        if mentions_ai(message.get("text")):
            self.submit(
                Job(
                    "mention",
                    room_id,
                    message_id=uuid.UUID(message["id"]),
                    thread_root_id=uuid.UUID(root) if root else None,
                )
            )
        else:
            self.submit(Job("maybe_meetup", room_id))

    # ------------------------------------------------------------ loops
    async def scan_once(self) -> int:
        jobs = await self.agent.due_jobs()
        for job in jobs:
            self.submit(job)
        return len(jobs)

    async def _consume(self) -> None:
        while True:
            job = await self._queue.get()
            try:
                await self.agent.run(job)
            finally:
                self._queue.task_done()

    async def _scan_loop(self) -> None:
        while True:
            await asyncio.sleep(self._interval)
            try:
                await self.scan_once()
            except Exception as exc:  # noqa: BLE001 - keep scanning; DB may be briefly down
                log.warning("AI silence scan failed: %s", type(exc).__name__)
