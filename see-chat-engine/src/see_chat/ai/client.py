"""LLM client seam. Production uses Gemini via `google-genai`; tests inject a fake."""
from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from typing import Protocol

log = logging.getLogger(__name__)


class LlmUnavailable(Exception):
    """The model could not produce text (rate limit exhausted, API error, empty answer)."""


class LlmClient(Protocol):
    async def generate(self, system: str, prompt: str) -> str: ...


class RateLimited(Exception):
    """Raised by a call wrapper to signal HTTP 429 to `with_backoff`."""


async def with_backoff[T](
    call: Callable[[], Awaitable[T]],
    *,
    retries: int = 4,
    base_delay_s: float = 1.0,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> T:
    """Retry `call` on RateLimited with exponential backoff (1, 2, 4, 8 s by default)."""
    for attempt in range(retries + 1):
        try:
            return await call()
        except RateLimited:
            if attempt == retries:
                raise LlmUnavailable("rate limited") from None
            delay = base_delay_s * 2**attempt
            log.warning("LLM rate limited; retrying in %.0fs", delay)
            await sleep(delay)
    raise AssertionError("unreachable")


class GeminiClient:
    def __init__(
        self,
        api_key: str,
        model: str,
        *,
        timeout_s: float = 30.0,
        retries: int = 4,
        base_delay_s: float = 1.0,
    ) -> None:
        from google import genai  # imported lazily: only needed when the AI is on

        self._client = genai.Client(api_key=api_key)
        self._model = model
        self._timeout = timeout_s
        self._retries = retries
        self._base_delay = base_delay_s

    async def generate(self, system: str, prompt: str) -> str:
        from google.genai import errors, types

        config = types.GenerateContentConfig(
            system_instruction=system,
            temperature=0.8,
            # Gemini 3 "thinks" by default and thinking tokens count against this limit; with
            # 512 and default thinking, replies (Georgian especially) came back cut mid-word.
            max_output_tokens=2048,
            thinking_config=types.ThinkingConfig(thinking_level="low"),
        )

        async def once() -> str:
            try:
                resp = await asyncio.wait_for(
                    self._client.aio.models.generate_content(
                        model=self._model, contents=prompt, config=config
                    ),
                    self._timeout,
                )
            except errors.APIError as exc:
                if exc.code in (429, 500, 503):  # quota or "model overloaded": retry
                    raise RateLimited from None
                # Never log the request/response bodies: they contain chat text.
                raise LlmUnavailable(f"gemini error {exc.code}") from None
            except TimeoutError:
                raise LlmUnavailable("gemini timeout") from None
            text = (resp.text or "").strip()
            if not text:
                raise LlmUnavailable("empty response")
            finish = getattr((resp.candidates or [None])[0], "finish_reason", None)
            if finish is not None and getattr(finish, "name", str(finish)) == "MAX_TOKENS":
                raise LlmUnavailable("truncated response")  # never post half a sentence
            return text

        return await with_backoff(once, retries=self._retries, base_delay_s=self._base_delay)
