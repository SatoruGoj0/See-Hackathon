import base64
import os

import pytest

from see_chat.config import Settings

DEV_SECRET = "dev-secret-for-tests-only-0123456789"
INTERNAL_SECRET = "internal-secret-for-tests"
ENC_KEY = base64.b64encode(os.urandom(32)).decode()


def make_settings(**overrides) -> Settings:
    base = dict(
        ENV="dev",
        DATABASE_URL="postgresql+asyncpg://x:y@127.0.0.1:1/none",
        ALLOWED_ORIGINS="",
        JWT_MODE="dev",
        JWT_DEV_SECRET=DEV_SECRET,
        INTERNAL_API_SECRET=INTERNAL_SECRET,
        ENCRYPTION_KEY=ENC_KEY,
    )
    base.update(overrides)
    return Settings(_env_file=None, **base)


@pytest.fixture
def settings() -> Settings:
    return make_settings()
