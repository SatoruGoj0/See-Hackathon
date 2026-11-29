import base64
import logging
import os
import time
import uuid
from datetime import UTC, datetime

import jwt
import pytest
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from pydantic import ValidationError

from see_chat.auth import AuthError, DevJwtAuthenticator, JwtAuthenticator
from see_chat.crypto import MessageCipher
from see_chat.logging_filters import RedactTokenFilter, redact
from see_chat.realtime.manager import InMemoryConnectionManager
from see_chat.realtime.protocol import AckCache, RateLimiter, client_frame_adapter
from see_chat.services.messages import (
    MAX_TEXT_LEN,
    MessageError,
    decode_cursor,
    encode_cursor,
    validate_text,
)
from see_chat.services.rooms import sign, verify_hmac

from .conftest import make_settings


# ---------------------------------------------------------------- crypto
def test_crypto_roundtrip_and_aad():
    c = MessageCipher(base64.b64encode(os.urandom(32)).decode())
    rid = uuid.uuid4()
    enc = c.encrypt("hello", aad=rid.bytes)
    assert len(enc.iv) == 12 and len(enc.tag) == 16
    assert c.decrypt(enc, aad=rid.bytes) == "hello"
    with pytest.raises(InvalidTag):
        c.decrypt(enc, aad=uuid.uuid4().bytes)


# ---------------------------------------------------------------- text + cursor
def test_validate_text():
    assert validate_text("hi") == "hi"
    for bad in ("", "   \n\t"):
        with pytest.raises(MessageError) as e:
            validate_text(bad)
        assert e.value.code == "empty"
    validate_text("x" * MAX_TEXT_LEN)
    with pytest.raises(MessageError) as e:
        validate_text("x" * (MAX_TEXT_LEN + 1))
    assert e.value.code == "too_long"


def test_cursor_roundtrip():
    ts = datetime(2026, 11, 28, 12, 0, 0, 123456, tzinfo=UTC)
    mid = uuid.uuid4()
    c = decode_cursor(encode_cursor(ts, mid))
    assert c.created_at == ts and c.id == mid


def _b64(s: str) -> str:
    return base64.urlsafe_b64encode(s.encode()).decode()


@pytest.mark.parametrize(
    "bad",
    ["", "!!!", _b64("nope|x"), _b64(f"2026-01-01T00:00:00|{uuid.uuid4()}")],  # last: naive ts
)
def test_cursor_rejects_garbage(bad):
    with pytest.raises(MessageError) as e:
        decode_cursor(bad)
    assert e.value.code == "bad_cursor"


# ---------------------------------------------------------------- HMAC
def test_hmac():
    body = b'{"group_id":"x"}'
    now = 1_800_000_000
    ts = str(now)
    sig = sign("s3cret", ts, body)
    assert verify_hmac("s3cret", ts, body, sig, now=now)
    assert verify_hmac("s3cret", ts, body, "sha256=" + sig, now=now)
    assert not verify_hmac("s3cret", ts, body + b" ", sig, now=now)
    assert not verify_hmac("other", ts, body, sig, now=now)
    assert not verify_hmac("s3cret", ts, body, sig, now=now + 301)
    assert verify_hmac("s3cret", ts, body, sig, now=now - 299)
    assert not verify_hmac("s3cret", None, body, sig, now=now)
    assert not verify_hmac("s3cret", "abc", body, sig, now=now)


# ---------------------------------------------------------------- JWT
@pytest.fixture(scope="module")
def ed_keys():
    priv = Ed25519PrivateKey.generate()
    pub = priv.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    ).decode()
    return priv, pub


def _token(priv, **claims):
    base = {
        "sub": str(uuid.uuid4()),
        "iss": "see-backend",
        "aud": "see-chat",
        "exp": int(time.time()) + 60,
    }
    base.update(claims)
    base = {k: v for k, v in base.items() if v is not None}
    return jwt.encode(base, priv, algorithm="EdDSA"), base.get("sub")


def _prod(pub):
    return JwtAuthenticator(
        algorithms=["EdDSA", "RS256"],
        issuer="see-backend",
        audience="see-chat",
        public_key=pub,
        leeway_s=0,
    )


def test_jwt_prod_valid(ed_keys):
    priv, pub = ed_keys
    tok, sub = _token(priv)
    assert _prod(pub).authenticate(tok) == uuid.UUID(sub)


@pytest.mark.parametrize(
    "claims",
    [
        {"exp": int(time.time()) - 10},
        {"iss": "evil"},
        {"aud": "other"},
        {"sub": "not-a-uuid"},
        {"exp": None},
        {"aud": None},
        {"sub": None},
    ],
)
def test_jwt_prod_rejects(ed_keys, claims):
    priv, pub = ed_keys
    tok, _ = _token(priv, **claims)
    with pytest.raises(AuthError):
        _prod(pub).authenticate(tok)


def test_jwt_prod_rejects_other_key_and_hs256(ed_keys):
    _, pub = ed_keys
    tok, _ = _token(Ed25519PrivateKey.generate())
    with pytest.raises(AuthError):
        _prod(pub).authenticate(tok)
    hs = jwt.encode(
        {"sub": str(uuid.uuid4()), "iss": "see-backend", "aud": "see-chat",
         "exp": int(time.time()) + 60},
        "secret",
        algorithm="HS256",
    )
    with pytest.raises(AuthError):
        _prod(pub).authenticate(hs)
    with pytest.raises(ValueError):
        JwtAuthenticator(algorithms=["HS256"], issuer="i", audience="a", public_key=pub)


def test_jwt_dev():
    a = DevJwtAuthenticator("s")
    uid = uuid.uuid4()
    assert a.authenticate(a.mint(uid)) == uid
    with pytest.raises(AuthError):
        a.authenticate(a.mint(uid, ttl_s=-10))
    with pytest.raises(AuthError):
        DevJwtAuthenticator("other").authenticate(a.mint(uid))


def test_settings_guards():
    with pytest.raises(ValidationError, match="ENV=dev"):
        make_settings(ENV="prod")
    with pytest.raises(ValidationError, match="ALLOWED_ORIGINS"):
        make_settings(ENV="prod", JWT_MODE="prod", ALLOWED_ORIGINS="")
    s = make_settings(
        ENV="prod",
        JWT_MODE="prod",
        ALLOWED_ORIGINS="https://a.app",
        JWT_ISSUER="i",
        JWT_AUDIENCE="a",
        JWT_PUBLIC_KEY="pem",
    )
    assert s.allowed_origins == ["https://a.app"]
    assert s.jwt_algorithms == ["EdDSA", "RS256"]


# ---------------------------------------------------------------- logging
def test_redact():
    assert (
        redact("GET /ws/rooms/x?token=abc.def.ghi HTTP/1.1")
        == "GET /ws/rooms/x?token=[REDACTED] HTTP/1.1"
    )
    assert redact("a?x=1&token=abc&y=2") == "a?x=1&token=[REDACTED]&y=2"
    assert redact("Authorization: Bearer eyJ.x.y") == "Authorization: Bearer [REDACTED]"


def test_filter_redacts_uvicorn_style_args():
    rec = logging.LogRecord(
        "uvicorn.access", logging.INFO, "", 0, '%s - "%s %s HTTP/%s" %d',
        ("1.2.3.4", "GET", "/ws/rooms/r?token=secret.jwt", "1.1", 101), None,
    )
    RedactTokenFilter().filter(rec)
    assert "secret" not in rec.getMessage()


# ---------------------------------------------------------------- protocol helpers
def test_rate_limiter():
    t = [0.0]
    rl = RateLimiter(10, 10.0, clock=lambda: t[0])
    assert all(rl.allow() for _ in range(10))
    assert not rl.allow()
    t[0] = 9.9
    assert not rl.allow()
    t[0] = 10.0
    assert rl.allow()


def test_ack_cache_bounded():
    c = AckCache(maxsize=2)
    a, b, d = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    for k, n in ((a, 1), (b, 2), (d, 3)):
        c.put(k, {"n": n})
    assert c.get(a) is None and c.get(d) == {"n": 3}


def test_frame_parsing():
    f = client_frame_adapter.validate_python(
        {"type": "message.send", "client_msg_id": str(uuid.uuid4()), "text": "hi"}
    )
    assert f.text == "hi" and f.reply_to_id is None
    with pytest.raises(ValidationError):
        client_frame_adapter.validate_python({"type": "message.send", "text": "x"})
    with pytest.raises(ValidationError):
        client_frame_adapter.validate_python({"type": "bogus"})


# ---------------------------------------------------------------- manager
class FakeWS:
    def __init__(self, fail=False):
        self.sent, self.fail = [], fail

    async def send_json(self, data):
        if self.fail:
            raise RuntimeError("dead")
        self.sent.append(data)


async def test_manager_broadcast_and_dead_sockets():
    m = InMemoryConnectionManager()
    room, u1, u2 = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    a, b, dead = FakeWS(), FakeWS(), FakeWS(fail=True)
    await m.connect(room, u1, a)
    await m.connect(room, u2, b)
    await m.connect(room, u2, dead)
    assert m.online_user_ids(room) == {u1, u2}
    await m.broadcast(room, {"x": 1}, exclude=a)
    assert a.sent == [] and b.sent == [{"x": 1}]
    assert m.socket_count(room) == 2  # dead socket dropped
    await m.disconnect(room, a)
    await m.disconnect(room, a)  # idempotent
    await m.disconnect(room, b)
    assert m.online_user_ids(room) == set()
    await m.broadcast(room, {"x": 2})  # empty room: no-op


# ---------------------------------------------------------------- Batch 2 units
def test_validate_emoji():
    from see_chat.services.messages import MessageError
    from see_chat.services.reactions import validate_emoji

    for ok in ("\U0001f44d", "\U0001f468‍\U0001f469‍\U0001f467", ":party:", "x" * 32):
        assert validate_emoji(ok) == ok
    for bad in ("", " ", "a b", "x" * 33, "\U0001f44d ", "a\nb", "\x00"):
        with pytest.raises(MessageError):
            validate_emoji(bad)


def test_mentions_ai():
    from see_chat.ai.guardrails import mentions_ai

    for yes in ("@AI help", "hey @ai!", "what do you think,@Ai?", "(@AI)"):
        assert mentions_ai(yes), yes
    for no in ("mail me at x@ai.com", "@aim high", "@AIR", "AI is cool", "", None):
        assert not mentions_ai(no), no


def test_quiet_hours_utc_plus_4():
    from datetime import UTC, datetime
    from zoneinfo import ZoneInfo

    from see_chat.ai.guardrails import local_midnight_utc, quiet_hours

    tz = ZoneInfo("Asia/Tbilisi")
    at = lambda h, m=0: datetime(2026, 1, 10, h, m, tzinfo=UTC)
    assert not quiet_hours(at(19, 59), tz)  # 23:59 local
    assert quiet_hours(at(20, 0), tz)  # 00:00 local
    assert quiet_hours(at(3, 59), tz)  # 07:59 local
    assert not quiet_hours(at(4, 0), tz)  # 08:00 local
    assert not quiet_hours(at(20, 0), tz, 0, 0)  # disabled
    assert quiet_hours(at(19, 0), tz, 22, 7)  # 23:00 local, wrapping window
    assert local_midnight_utc(at(21, 0), tz) == datetime(2026, 1, 10, 20, 0, tzinfo=UTC)


async def test_backoff_on_rate_limit():
    from see_chat.ai.client import LlmUnavailable, RateLimited, with_backoff

    sleeps: list[float] = []

    async def fake_sleep(s: float) -> None:
        sleeps.append(s)

    attempts = {"n": 0}

    async def flaky() -> str:
        attempts["n"] += 1
        if attempts["n"] < 3:
            raise RateLimited
        return "ok"

    assert await with_backoff(flaky, sleep=fake_sleep) == "ok"
    assert sleeps == [1.0, 2.0]

    async def always() -> str:
        raise RateLimited

    sleeps.clear()
    with pytest.raises(LlmUnavailable):
        await with_backoff(always, retries=4, sleep=fake_sleep)
    assert sleeps == [1.0, 2.0, 4.0, 8.0]


def test_pick_language():
    import uuid as _uuid

    from see_chat.ai.context import pick_language

    u = [_uuid.uuid4() for _ in range(4)]
    assert pick_language({}) is None
    assert pick_language({u[0]: {"ka"}, u[1]: {"en"}}) is None  # nothing shared
    assert pick_language({u[0]: {"ka", "en"}, u[1]: {"en"}, u[2]: {"ka", "en"}}) == "en"
    assert pick_language({u[0]: {"ka", "ru"}, u[1]: {"ka", "ru"}}) == "ka"  # tie: stable


def test_prompts_only_use_context_fields():
    import uuid as _uuid

    from see_chat.ai import prompts
    from see_chat.ai.context import RoomContext

    ctx = RoomContext(
        room_id=_uuid.uuid4(), group_id=_uuid.uuid4(), topic_id=1, ai_enabled=True,
        stage="warm_up", first_prompt_sent=True, topic="Hiking", goal_type="friends",
        members=["Ana", "Gio"], transcript=[("Ana", "hi"), ("AI", "hello")],
    )
    for build in (prompts.icebreaker, prompts.mention, prompts.reengage, prompts.meetup):
        p = build(ctx)
        assert "Hiking" in p and "Ana: hi" in p
    assert "language most used" in prompts.system_prompt(ctx)
    ctx.language = "ka"
    assert "'ka'" in prompts.system_prompt(ctx)


def test_ai_settings_validation():
    from .conftest import make_settings

    s = make_settings()
    assert s.ai_enabled is False and s.ai_default_tz == "Asia/Tbilisi"
    assert s.thread_replies_on_root_delete == "keep"
    with pytest.raises(ValidationError):
        make_settings(AI_DEFAULT_TZ="Mars/Olympus")
    with pytest.raises(ValidationError):
        make_settings(THREAD_REPLIES_ON_ROOT_DELETE="maybe")
