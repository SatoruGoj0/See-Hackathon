"""The AI agent (SPEC §8): icebreaker, @AI replies, re-engagement after silence, meetup proposal.

Every trigger follows the same path:
  gate (AI on, group active, not quiet hours, under the rate limit, trigger-specific check)
  -> build context -> call the LLM (no DB connection held) -> one transaction that locks
  room_ai_states, re-checks the trigger and the rate limit, inserts the message and moves the
  stage -> broadcast.
Any failure is logged by exception type only and skipped: the chat never waits on the AI.
"""
from __future__ import annotations

import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from see_chat.ai import prompts
from see_chat.ai.client import LlmClient, LlmUnavailable
from see_chat.ai.context import RoomContext, build_context, load_room
from see_chat.ai.guardrails import quiet_hours, rate_ok
from see_chat.config import Settings
from see_chat.db import not_deleted
from see_chat.models import ChatRoom, MatchGroup, Message, RoomAiState
from see_chat.services import messages

log = logging.getLogger(__name__)

# Stage machine (room_ai_states.conversation_stage)
ICEBREAKER, WARM_UP, MEETUP_PROMPT, IDLE = "icebreaker", "warm_up", "meetup_prompt", "idle"
READINESS_EVERY = 10  # ask the model "ready to meet?" at most once per this many user messages


@dataclass(frozen=True, slots=True)
class Job:
    kind: str  # "icebreaker" | "mention" | "reengage" | "maybe_meetup"
    room_id: uuid.UUID
    message_id: uuid.UUID | None = None
    thread_root_id: uuid.UUID | None = None


Transition = Callable[[RoomAiState], dict[str, Any] | None]


def _after_meetup(state: RoomAiState) -> dict[str, Any]:
    """Any AI turn after the meetup proposal moves the room to `idle`."""
    return {"conversation_stage": IDLE} if state.conversation_stage == MEETUP_PROMPT else {}


class AiAgent:
    """`deps` is the app state: `.db`, `.cipher` and `.connections` are read at use time."""

    def __init__(
        self,
        deps: Any,
        llm: LlmClient,
        settings: Settings,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.deps = deps
        self.llm = llm
        self.s = settings
        self.clock = clock
        self.tz = ZoneInfo(settings.ai_default_tz)

    # ------------------------------------------------------------ entry point
    async def run(self, job: Job) -> None:
        handler = {
            "icebreaker": self.icebreaker,
            "mention": self.mention,
            "reengage": self.reengage,
            "maybe_meetup": self.maybe_meetup,
        }[job.kind]
        try:
            await handler(job)
        except LlmUnavailable as exc:  # our own fixed reasons ("gemini error 503"), no chat text
            log.warning("AI %s skipped for room %s: LlmUnavailable (%s)", job.kind, job.room_id, exc)
        except Exception as exc:  # noqa: BLE001 - silent skip; never log message text
            log.warning("AI %s skipped for room %s: %s", job.kind, job.room_id, type(exc).__name__)

    # ------------------------------------------------------------ triggers
    async def icebreaker(self, job: Job) -> None:
        ctx = await self._prepare(job.room_id, check=lambda c: not c.first_prompt_sent)
        if ctx is None:
            return
        text = await self.llm.generate(prompts.system_prompt(ctx), prompts.icebreaker(ctx))

        def transition(state: RoomAiState) -> dict[str, Any] | None:
            if state.first_prompt_sent:
                return None
            return {"first_prompt_sent": True, "conversation_stage": WARM_UP}

        await self._post(ctx, text, "icebreaker", transition)

    async def mention(self, job: Job) -> None:
        ctx = await self._prepare(job.room_id, thread_root_id=job.thread_root_id)
        if ctx is None:
            return
        text = await self.llm.generate(prompts.system_prompt(ctx), prompts.mention(ctx))
        await self._post(ctx, text, "text", _after_meetup, reply_to_id=job.message_id)

    async def reengage(self, job: Job) -> None:
        ctx = await self._prepare(job.room_id, check=lambda c: c.first_prompt_sent)
        if ctx is None:
            return
        text = await self.llm.generate(prompts.system_prompt(ctx), prompts.reengage(ctx))
        await self._post(ctx, text, "text", _after_meetup)

    async def maybe_meetup(self, job: Job) -> None:
        ctx = await self._prepare(job.room_id, check=lambda c: c.stage == WARM_UP)
        if ctx is None:
            return
        async with self.deps.db.sessionmaker() as session:
            n = await self._user_message_count(session, job.room_id)
        if n < self.s.ai_meetup_min_messages:
            if n == 0 or n % READINESS_EVERY != 0:
                return
            verdict = await self.llm.generate(
                "You judge group chats. Answer with exactly READY or NOT_READY.",
                prompts.readiness(ctx),
            )
            if verdict.strip().upper().rstrip(".") != "READY":
                return
        text = await self.llm.generate(prompts.system_prompt(ctx), prompts.meetup(ctx))

        def transition(state: RoomAiState) -> dict[str, Any] | None:
            if state.conversation_stage != WARM_UP:
                return None
            return {"conversation_stage": MEETUP_PROMPT}

        await self._post(ctx, text, "meetup_proposal", transition)

    # ------------------------------------------------------------ silence scanner
    async def due_jobs(self) -> list[Job]:
        """Rooms that need an icebreaker (e.g. skipped in quiet hours) or a re-engagement:
        the last main-chat message is from a user, older than AI_SILENCE_S, and newer than the
        last AI message (so it fires once per silent period)."""
        now = self.clock()
        jobs: list[Job] = []
        async with self.deps.db.sessionmaker() as session:
            base = not_deleted(
                select(ChatRoom.id)
                .join(RoomAiState, RoomAiState.room_id == ChatRoom.id)
                .join(MatchGroup, MatchGroup.id == ChatRoom.group_id)
                .where(ChatRoom.ai_enabled.is_(True), MatchGroup.status == "active"),
                ChatRoom,
                RoomAiState,
                MatchGroup,
            )
            pending = await session.scalars(base.where(RoomAiState.first_prompt_sent.is_(False)))
            jobs += [Job("icebreaker", rid) for rid in pending]

            last = (
                not_deleted(
                    select(Message.room_id, Message.sender_type, Message.created_at)
                    .where(
                        Message.thread_root_id.is_(None),
                        Message.sender_type != "system",
                        Message.created_at > now - timedelta(days=7),
                    )
                    .order_by(Message.room_id, Message.created_at.desc(), Message.id.desc())
                    .distinct(Message.room_id),
                    Message,
                )
            ).subquery()
            silent = await session.scalars(
                base.join(last, last.c.room_id == ChatRoom.id).where(
                    RoomAiState.first_prompt_sent.is_(True),
                    last.c.sender_type == "user",
                    last.c.created_at <= now - timedelta(seconds=self.s.ai_silence_s),
                    or_(
                        RoomAiState.last_ai_message_at.is_(None),
                        RoomAiState.last_ai_message_at < last.c.created_at,
                    ),
                )
            )
            jobs += [Job("reengage", rid) for rid in silent]
        return jobs

    # ------------------------------------------------------------ helpers
    async def _prepare(
        self,
        room_id: uuid.UUID,
        *,
        thread_root_id: uuid.UUID | None = None,
        check: Callable[[RoomContext], bool] = lambda c: True,
    ) -> RoomContext | None:
        cipher = self.deps.cipher
        if cipher is None or quiet_hours(
            self.clock(), self.tz, self.s.ai_quiet_start_hour, self.s.ai_quiet_end_hour
        ):
            return None
        async with self.deps.db.sessionmaker() as session:
            ctx = await load_room(session, room_id)
            if ctx is None or not ctx.ai_enabled or not check(ctx):
                return None
            if not await self._rate_ok(session, room_id):
                return None
            return await build_context(
                session,
                cipher,
                ctx,
                thread_root_id=thread_root_id,
                history=self.s.ai_history_messages,
            )

    async def _rate_ok(self, session: AsyncSession, room_id: uuid.UUID) -> bool:
        return await rate_ok(
            session,
            room_id,
            now=self.clock(),
            tz=self.tz,
            max_per_minute=self.s.ai_max_per_minute,
            max_per_day=self.s.ai_max_per_day,
        )

    @staticmethod
    async def _user_message_count(session: AsyncSession, room_id: uuid.UUID) -> int:
        return await session.scalar(
            not_deleted(
                select(func.count()).where(
                    Message.room_id == room_id, Message.sender_type == "user"
                ),
                Message,
            )
        ) or 0

    async def _post(
        self,
        ctx: RoomContext,
        text: str,
        message_type: str,
        transition: Transition,
        *,
        reply_to_id: uuid.UUID | None = None,
    ) -> None:
        text = text.strip()[: messages.MAX_TEXT_LEN]
        if not text:
            return
        cipher = self.deps.cipher
        async with self.deps.db.sessionmaker() as session:
            async with session.begin():
                # Lock the AI state row: serializes AI posts per room, so the re-checks hold.
                state = await session.scalar(
                    not_deleted(
                        select(RoomAiState).where(RoomAiState.room_id == ctx.room_id), RoomAiState
                    ).with_for_update()
                )
                if state is None:
                    return
                changes = transition(state)
                if changes is None or not await self._rate_ok(session, ctx.room_id):
                    return
                target = await messages.check_context(
                    session,
                    room_id=ctx.room_id,
                    reply_to_id=reply_to_id,
                    thread_root_id=ctx.thread_root_id,
                )
                msg = await messages.insert_message(
                    session,
                    cipher,
                    room_id=ctx.room_id,
                    text=text,
                    sender_id=None,
                    sender_type="ai_agent",
                    message_type=message_type,
                    reply_to_id=reply_to_id,
                    thread_root_id=ctx.thread_root_id,
                )
                await session.execute(
                    update(RoomAiState)
                    .where(RoomAiState.room_id == ctx.room_id)
                    .values(last_ai_message_at=msg.created_at, updated_at=func.now(), **changes)
                )
            payload = messages.serialize(cipher, msg, target)
            thread = (
                await messages.thread_summary(session, ctx.room_id, ctx.thread_root_id)
                if ctx.thread_root_id
                else None
            )
        log.info("AI posted %s in room %s", message_type, ctx.room_id)
        conns = self.deps.connections
        await conns.broadcast(ctx.room_id, {"type": "message.new", "message": payload})
        if thread is not None:
            await conns.broadcast(ctx.room_id, {"type": "thread.updated", **thread})
