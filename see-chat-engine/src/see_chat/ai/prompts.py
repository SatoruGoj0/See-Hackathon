"""Prompt templates. Inputs are only what RoomContext holds (see context.py for the privacy rule)."""
from __future__ import annotations

from see_chat.ai.context import RoomContext

SYSTEM = """You are the friendly host of a small SEE group chat. SEE matches people with a shared \
interest so they can meet in person. Your job is to help the group get comfortable and, \
eventually, plan a meetup.

Rules:
- Write one short chat message (at most 3 sentences). No greetings like "As an AI".
- Be warm, concrete and inclusive; address the group, not one person, unless asked directly.
- Never ask for or mention contact details, addresses, exact locations, ages or other personal data.
- Never invent facts about the members.
- Reply with the message text only."""


def system_prompt(ctx: RoomContext) -> str:
    if ctx.language:
        lang = f"Write in the language with code '{ctx.language}'."
    else:
        lang = (
            "Write in the language most used in the recent messages; "
            "if there are none, use English."
        )
    return f"{SYSTEM}\n- {lang}"


def _header(ctx: RoomContext) -> str:
    lines = [
        f"Group topic: {ctx.topic or 'general'}",
        f"Group goal: {ctx.goal_type or 'unspecified'}",
        f"Members: {', '.join(ctx.members) or 'unknown'}",
    ]
    if ctx.transcript:
        lines.append("\nRecent messages (oldest first):")
        lines.extend(f"{who}: {text}" for who, text in ctx.transcript)
    else:
        lines.append("\nNo messages yet.")
    return "\n".join(lines)


def icebreaker(ctx: RoomContext) -> str:
    return (
        f"{_header(ctx)}\n\nThe group was just created. Welcome everyone and ask one fun, easy "
        "question about the group topic that everybody can answer."
    )


def mention(ctx: RoomContext) -> str:
    where = "in a thread" if ctx.thread_root_id else "in the group chat"
    return (
        f"{_header(ctx)}\n\nThe last message mentions you (@AI) {where}. Answer it helpfully "
        "and briefly, in context."
    )


def reengage(ctx: RoomContext) -> str:
    return (
        f"{_header(ctx)}\n\nThe chat has been quiet for a while. Ask one new, light question "
        "related to the topic or the earlier conversation to get people talking again."
    )


def meetup(ctx: RoomContext) -> str:
    return (
        f"{_header(ctx)}\n\nThe group seems ready to meet. Propose meeting in person: suggest a "
        "type of place that fits the topic (not a specific address) and two or three time "
        "options (e.g. 'Saturday afternoon'), and ask what works for everyone."
    )


def readiness(ctx: RoomContext) -> str:
    return (
        f"{_header(ctx)}\n\nIs this group warmed up enough that suggesting an in-person meetup "
        "would feel natural now? Answer with exactly one word: READY or NOT_READY."
    )
