"""Environment-driven settings. Everything comes from env vars (or a local .env file)."""
from __future__ import annotations

import sys
from functools import lru_cache
from typing import Annotated, Literal

from pydantic import Field, ValidationError, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


def _split_csv(v: object) -> object:
    if isinstance(v, str):
        return [o.strip() for o in v.split(",") if o.strip()]
    return v


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env", env_file_encoding="utf-8", extra="ignore", populate_by_name=True
    )

    env: Literal["dev", "prod"] = Field(default="prod", alias="ENV")
    host: str = Field(default="127.0.0.1", alias="HOST")
    port: int = Field(default=8002, alias="PORT")
    log_level: str = Field(default="info", alias="LOG_LEVEL")

    database_url: str = Field(alias="DATABASE_URL")
    db_pool_size: int = Field(default=5, alias="DB_POOL_SIZE")
    db_max_overflow: int = Field(default=5, alias="DB_MAX_OVERFLOW")

    # Base64 of 32 random bytes. Validated lazily by see_chat.crypto so /health works without it.
    encryption_key: str | None = Field(default=None, alias="ENCRYPTION_KEY")

    allowed_origins: Annotated[list[str], NoDecode] = Field(default=[], alias="ALLOWED_ORIGINS")

    # --- JWT (SPEC §4). The main backend's exact choices are still open (SPEC §11.1).
    # "prod": asymmetric verification with JWT_PUBLIC_KEY (PEM) or JWT_JWKS_URL.
    # "dev":  HS256 with JWT_DEV_SECRET; allowed only when ENV=dev.
    jwt_mode: Literal["dev", "prod"] = Field(default="prod", alias="JWT_MODE")
    jwt_algorithms: Annotated[list[str], NoDecode] = Field(
        default=["EdDSA", "RS256"], alias="JWT_ALGORITHMS"
    )
    jwt_public_key: str | None = Field(default=None, alias="JWT_PUBLIC_KEY")
    jwt_jwks_url: str | None = Field(default=None, alias="JWT_JWKS_URL")
    jwt_issuer: str | None = Field(default=None, alias="JWT_ISSUER")
    jwt_audience: str | None = Field(default=None, alias="JWT_AUDIENCE")
    jwt_leeway_s: int = Field(default=30, alias="JWT_LEEWAY_S")
    jwt_dev_secret: str | None = Field(default=None, alias="JWT_DEV_SECRET")

    # --- Internal API (SPEC §7.2)
    internal_api_secret: str | None = Field(default=None, alias="INTERNAL_API_SECRET")
    internal_max_skew_s: int = Field(default=300, alias="INTERNAL_MAX_SKEW_S")

    # --- WebSocket limits (SPEC §7.3)
    ws_ping_interval_s: float = Field(default=30.0, alias="WS_PING_INTERVAL_S")
    ws_idle_timeout_s: float = Field(default=90.0, alias="WS_IDLE_TIMEOUT_S")
    ws_max_frame_bytes: int = Field(default=16 * 1024, alias="WS_MAX_FRAME_BYTES")
    ws_rate_limit_count: int = Field(default=10, alias="WS_RATE_LIMIT_COUNT")
    ws_rate_limit_window_s: float = Field(default=10.0, alias="WS_RATE_LIMIT_WINDOW_S")

    # --- Threads (SPEC §11.3): after a root is deleted, are its replies still readable?
    #   keep: GET .../threads/{root_id}/messages still works and returns a {id, deleted} root stub
    #   hide: the whole thread returns 404
    thread_replies_on_root_delete: Literal["keep", "hide"] = Field(
        default="keep", alias="THREAD_REPLIES_ON_ROOT_DELETE"
    )

    # --- AI agent (SPEC §8). Off unless AI_ENABLED=true and GEMINI_API_KEY is set.
    ai_enabled: bool = Field(default=False, alias="AI_ENABLED")
    gemini_api_key: str | None = Field(default=None, alias="GEMINI_API_KEY")
    gemini_model: str = Field(default="gemini-3.8-flash", alias="GEMINI_MODEL")
    # Groups have no time-zone column yet; quiet hours use this zone (UTC+4).
    ai_default_tz: str = Field(default="Asia/Tbilisi", alias="AI_DEFAULT_TZ")
    ai_quiet_start_hour: int = Field(default=0, ge=0, le=24, alias="AI_QUIET_START_HOUR")
    ai_quiet_end_hour: int = Field(default=8, ge=0, le=24, alias="AI_QUIET_END_HOUR")
    ai_silence_s: int = Field(default=2 * 3600, ge=0, alias="AI_SILENCE_S")
    ai_scan_interval_s: float = Field(default=300.0, gt=0, alias="AI_SCAN_INTERVAL_S")
    ai_max_per_minute: int = Field(default=1, ge=1, alias="AI_MAX_PER_MINUTE")
    ai_max_per_day: int = Field(default=20, ge=1, alias="AI_MAX_PER_DAY")
    ai_meetup_min_messages: int = Field(default=15, ge=1, alias="AI_MEETUP_MIN_MESSAGES")
    ai_history_messages: int = Field(default=30, ge=1, le=200, alias="AI_HISTORY_MESSAGES")
    ai_request_timeout_s: float = Field(default=60.0, gt=0, alias="AI_REQUEST_TIMEOUT_S")

    @field_validator("allowed_origins", "jwt_algorithms", mode="before")
    @classmethod
    def _csv(cls, v: object) -> object:
        return _split_csv(v)

    @model_validator(mode="after")
    def _check_mode(self) -> Settings:
        if self.jwt_mode == "dev":
            if self.env != "dev":
                raise ValueError("JWT_MODE=dev requires ENV=dev")
            if not self.jwt_dev_secret:
                raise ValueError("JWT_MODE=dev requires JWT_DEV_SECRET")
        try:
            from zoneinfo import ZoneInfo

            ZoneInfo(self.ai_default_tz)
        except Exception as exc:
            raise ValueError(f"AI_DEFAULT_TZ: unknown time zone {self.ai_default_tz!r}") from exc
        if self.env == "prod":
            missing = [
                name
                for name, val in (
                    ("ALLOWED_ORIGINS", self.allowed_origins),
                    ("INTERNAL_API_SECRET", self.internal_api_secret),
                    ("JWT_ISSUER", self.jwt_issuer),
                    ("JWT_AUDIENCE", self.jwt_audience),
                    ("JWT_PUBLIC_KEY or JWT_JWKS_URL", self.jwt_public_key or self.jwt_jwks_url),
                )
                if not val
            ]
            if missing:
                raise ValueError(f"ENV=prod requires: {', '.join(missing)}")
        return self


@lru_cache
def get_settings() -> Settings:
    """Load settings once, exiting with a readable message instead of a traceback."""
    try:
        return Settings()  # type: ignore[call-arg]
    except ValidationError as exc:
        for e in exc.errors():
            loc = ".".join(str(p) for p in e["loc"]) or "settings"
            print(f"[config] {loc}: {e['msg']}", file=sys.stderr)
        print("[config] copy .env.example to .env or export the variables.", file=sys.stderr)
        raise SystemExit(2) from None
