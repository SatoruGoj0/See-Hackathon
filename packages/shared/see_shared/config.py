"""Environment-driven settings shared by every SEE process."""
from __future__ import annotations

import sys

from pydantic import Field, ValidationError
from pydantic_settings import BaseSettings, SettingsConfigDict


class BaseServiceSettings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    host: str = Field(default="127.0.0.1", alias="HOST")
    port: int = Field(default=8000, alias="PORT")
    database_url: str = Field(alias="DATABASE_URL")
    log_level: str = Field(default="info", alias="LOG_LEVEL")
    encryption_key: str | None = Field(default=None, alias="ENCRYPTION_KEY")
    encryption_key_version: int = Field(default=1, alias="ENCRYPTION_KEY_VERSION")


def load_settings[T: BaseServiceSettings](cls: type[T]) -> T:
    """Load settings or exit with a readable message instead of a traceback."""
    try:
        return cls()  # type: ignore[call-arg]
    except ValidationError as exc:
        missing = [".".join(str(p) for p in e["loc"]) for e in exc.errors()]
        print(f"[config] invalid or missing settings: {', '.join(missing)}", file=sys.stderr)
        print("[config] copy .env.example to .env or export the variables.", file=sys.stderr)
        raise SystemExit(2) from None
