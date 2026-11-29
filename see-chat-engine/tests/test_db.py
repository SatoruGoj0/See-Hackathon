"""Integration tests against a real PostgreSQL. Skipped unless TEST_DATABASE_URL is set, e.g.
    TEST_DATABASE_URL=postgresql+asyncpg://postgres:postgres@127.0.0.1:5432/postgres

Everything runs in a throwaway schema (dropped afterwards); nothing touches `public`.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import os
import time
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool
from starlette.websockets import WebSocketDisconnect

from see_chat.auth import DevJwtAuthenticator
from see_chat.db import Database
from see_chat.main import create_app
from see_chat.services.rooms import sign

from .conftest import DEV_SECRET, INTERNAL_SECRET, make_settings

DB_URL = os.environ.get("TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not DB_URL, reason="TEST_DATABASE_URL not set")

SCHEMA = f"see_chat_test_{uuid.uuid4().hex[:8]}"
# The app connects as this role, which has exactly the prod `see_chat` grants (tests/grants.sql).
ROLE = f"see_chat_t_{uuid.uuid4().hex[:8]}"
MINT = DevJwtAuthenticator(DEV_SECRET)


def _engine():
    return create_async_engine(
        DB_URL, poolclass=NullPool, connect_args={"server_settings": {"search_path": SCHEMA}}
    )


def sql(stmt: str, params: dict | None = None):
    async def go():
        eng = _engine()
        try:
            async with eng.begin() as conn:
                res = await conn.execute(text(stmt), params or {})
                return res.mappings().all() if res.returns_rows else None
        finally:
            await eng.dispose()

    return asyncio.run(go())


@pytest.fixture(scope="module", autouse=True)
def schema():
    ddl = (Path(__file__).parent / "schema.sql").read_text()

    async def setup():
        eng = create_async_engine(DB_URL, poolclass=NullPool)
        async with eng.begin() as conn:
            await conn.execute(text(f'CREATE SCHEMA "{SCHEMA}"'))
            await conn.execute(text(f'SET search_path TO "{SCHEMA}"'))
            for stmt in filter(str.strip, ddl.split(";")):
                await conn.execute(text(stmt))
            await conn.execute(text(f"CREATE ROLE {ROLE} NOLOGIN"))
            await conn.execute(text(f"GRANT {ROLE} TO CURRENT_USER"))
            grants = (Path(__file__).parent / "grants.sql").read_text()
            grants = grants.replace("{role}", ROLE).replace("{schema}", SCHEMA)
            for stmt in filter(str.strip, grants.split(";")):
                await conn.execute(text(stmt))
        await eng.dispose()

    async def teardown():
        eng = create_async_engine(DB_URL, poolclass=NullPool)
        async with eng.begin() as conn:
            await conn.execute(text(f'DROP SCHEMA "{SCHEMA}" CASCADE'))
            await conn.execute(text(f"DROP OWNED BY {ROLE}"))
            await conn.execute(text(f"DROP ROLE {ROLE}"))
        await eng.dispose()

    asyncio.run(setup())
    yield
    asyncio.run(teardown())


def app_db() -> Database:
    """The app's Database, as the restricted role inside the test schema."""
    db = Database.__new__(Database)
    db.engine = create_async_engine(
        DB_URL, connect_args={"server_settings": {"search_path": SCHEMA, "role": ROLE}}
    )
    db.sessionmaker = async_sessionmaker(db.engine, expire_on_commit=False)
    return db


@contextlib.contextmanager
def client_for(llm=None, **overrides):
    settings = make_settings(**{"DATABASE_URL": DB_URL, "WS_RATE_LIMIT_COUNT": "10", **overrides})
    app = create_app(settings, llm=llm)
    with TestClient(app) as c:
        app.state.db = app_db()
        yield c


@pytest.fixture
def app_client():
    with client_for() as c:
        yield c


# ---------------------------------------------------------------- seed helpers
def make_user(name="u") -> uuid.UUID:
    return sql(
        "INSERT INTO users (email, password_hash, display_name, birth_date) "
        "VALUES (:e, 'x', :n, '2000-01-01') RETURNING id",
        {"e": f"{uuid.uuid4()}@t", "n": name},
    )[0]["id"]


def make_group(status="active") -> uuid.UUID:
    return sql("INSERT INTO match_groups (status) VALUES (:s) RETURNING id", {"s": status})[0][
        "id"
    ]


def add_member(gid, uid, consent="accepted", member="active", deleted=False):
    sql(
        "INSERT INTO group_members (group_id, user_id, consent_status, member_status, is_deleted)"
        " VALUES (:g, :u, :c, :m, :d)",
        {"g": gid, "u": uid, "c": consent, "m": member, "d": deleted},
    )


def internal_post(client, group_id, *, secret=INTERNAL_SECRET, ts=None):
    body = json.dumps({"group_id": str(group_id)}).encode()
    ts = str(ts if ts is not None else int(time.time()))
    return client.post(
        "/internal/rooms",
        content=body,
        headers={
            "X-SEE-Timestamp": ts,
            "X-SEE-Signature": sign(secret, ts, body),
            "Content-Type": "application/json",
        },
    )


@pytest.fixture
def room(app_client):
    """An active group with two accepted members and a room created via the internal API."""
    gid = make_group()
    alice, bob = make_user("Alice"), make_user("Bob")
    add_member(gid, alice)
    add_member(gid, bob)
    r = internal_post(app_client, gid)
    assert r.status_code == 200, r.text
    return {"gid": gid, "room_id": uuid.UUID(r.json()["room_id"]), "alice": alice, "bob": bob}


def auth(uid):
    return {"Authorization": f"Bearer {MINT.mint(uid)}"}


def ws_url(room_id, uid):
    return f"/ws/rooms/{room_id}?token={MINT.mint(uid)}"


def send(ws, text, **extra):
    cid = str(uuid.uuid4())
    ws.send_json({"type": "message.send", "client_msg_id": cid, "text": text, **extra})
    return cid


# ---------------------------------------------------------------- Phase 3: internal rooms
def test_internal_create_is_idempotent_and_transactional(app_client):
    gid = make_group()
    r1 = internal_post(app_client, gid)
    assert r1.status_code == 200 and r1.json()["created"] is True
    r2 = internal_post(app_client, gid)
    assert r2.json() == {"room_id": r1.json()["room_id"], "created": False}
    rid = r1.json()["room_id"]
    assert sql("SELECT count(*) AS n FROM chat_rooms WHERE group_id=:g", {"g": gid})[0]["n"] == 1
    assert sql("SELECT count(*) AS n FROM room_ai_states WHERE room_id=:r", {"r": rid})[0]["n"] == 1
    msgs = sql("SELECT sender_type, message_type, sender_id FROM messages WHERE room_id=:r",
               {"r": rid})
    assert [dict(m) for m in msgs] == [
        {"sender_type": "system", "message_type": "system", "sender_id": None}
    ]


def test_internal_preconditions(app_client):
    assert internal_post(app_client, uuid.uuid4()).status_code == 404
    assert internal_post(app_client, make_group("pending_consent")).status_code == 409
    gid = make_group()
    sql("UPDATE match_groups SET is_deleted=true WHERE id=:g", {"g": gid})
    assert internal_post(app_client, gid).status_code == 404


def test_internal_auth(app_client):
    gid = make_group()
    assert internal_post(app_client, gid, secret="wrong").status_code == 401
    assert internal_post(app_client, gid, ts=int(time.time()) - 301).status_code == 401


# ---------------------------------------------------------------- Phase 1: membership
@pytest.mark.parametrize(
    "kwargs",
    [
        {"consent": "pending"},
        {"member": "left"},
        {"deleted": True},
    ],
)
def test_ws_membership_rules(app_client, room, kwargs):
    uid = make_user()
    add_member(room["gid"], uid, **kwargs)
    with app_client.websocket_connect(ws_url(room["room_id"], uid)) as ws:
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_json()
    assert exc.value.code == 4403
    assert app_client.get(f"/rooms/{room['room_id']}", headers=auth(uid)).status_code == 403


def test_ws_deleted_room_and_unknown_room(app_client, room):
    with app_client.websocket_connect(ws_url(uuid.uuid4(), room["alice"])) as ws:
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_json()
    assert exc.value.code == 4403
    sql("UPDATE chat_rooms SET is_deleted=true WHERE id=:r", {"r": room["room_id"]})
    with app_client.websocket_connect(ws_url(room["room_id"], room["alice"])) as ws:
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_json()
    assert exc.value.code == 4403


def test_ws_ready_ping_and_errors(app_client, room):
    with app_client.websocket_connect(ws_url(room["room_id"], room["alice"])) as ws:
        assert ws.receive_json() == {
            "type": "ready", "room_id": str(room["room_id"]), "user_id": str(room["alice"])
        }
        ws.send_json({"type": "ping"})
        assert ws.receive_json() == {"type": "pong"}
        ws.send_text("not json")
        assert ws.receive_json()["code"] == "bad_frame"
        ws.send_text(json.dumps({"type": "ping", "pad": "x" * 17000}))
        assert ws.receive_json()["code"] == "frame_too_large"
        ws.send_json({"type": "reaction.add", "message_id": str(uuid.uuid4()), "emoji": "x"})
        assert ws.receive_json()["code"] == "not_found"


def test_ws_rate_limit(app_client, room):
    with app_client.websocket_connect(ws_url(room["room_id"], room["alice"])) as ws:
        ws.receive_json()
        for i in range(10):
            send(ws, f"m{i}")
            assert "message" in ws.receive_json()
        send(ws, "one too many")
        assert ws.receive_json()["error"]["code"] == "rate_limited"


# ---------------------------------------------------------------- Phase 2: messages
def test_send_ack_broadcast_and_history(app_client, room):
    rid = room["room_id"]
    with app_client.websocket_connect(ws_url(rid, room["alice"])) as a, \
            app_client.websocket_connect(ws_url(rid, room["bob"])) as b:
        a.receive_json(), b.receive_json()
        cid = send(a, "hello bob")
        ack = a.receive_json()
        assert ack["type"] == "ack" and ack["client_msg_id"] == cid
        msg = ack["message"]
        assert msg["text"] == "hello bob" and msg["sender_id"] == str(room["alice"])
        assert b.receive_json() == {"type": "message.new", "message": msg}

        # idempotent resend: same ACK, no second row
        a.send_json({"type": "message.send", "client_msg_id": cid, "text": "hello bob"})
        assert a.receive_json() == ack

        send(a, "   ")
        assert a.receive_json()["error"]["code"] == "empty"
        send(a, "x" * 4001)
        assert a.receive_json()["error"]["code"] == "too_long"

    # stored encrypted, never plaintext
    row = sql("SELECT body_encrypted FROM messages WHERE id=:i", {"i": msg["id"]})[0]
    assert b"hello bob" not in bytes(row["body_encrypted"])

    hist = app_client.get(f"/rooms/{rid}/messages", headers=auth(room["bob"])).json()
    texts = [m["text"] for m in hist["messages"]]
    assert texts == ["hello bob", "Room created"]
    assert sql("SELECT count(*) AS n FROM messages WHERE room_id=:r", {"r": rid})[0]["n"] == 2


def test_reply_and_delete(app_client, room):
    rid = room["room_id"]
    with app_client.websocket_connect(ws_url(rid, room["alice"])) as a, \
            app_client.websocket_connect(ws_url(rid, room["bob"])) as b:
        a.receive_json(), b.receive_json()
        send(a, "original")
        orig = a.receive_json()["message"]
        b.receive_json()

        send(b, "reply!", reply_to_id=orig["id"])
        reply = b.receive_json()["message"]
        a.receive_json()
        assert reply["reply_to"] == {
            "id": orig["id"], "deleted": False, "sender_id": str(room["alice"]),
            "sender_type": "user", "text": "original",
        }

        send(b, "bad reply", reply_to_id=str(uuid.uuid4()))
        assert b.receive_json()["error"]["code"] == "reply_not_found"

        # bob can't delete alice's message
        b.send_json({"type": "message.delete", "message_id": orig["id"]})
        assert b.receive_json()["code"] == "forbidden"

        a.send_json({"type": "message.delete", "message_id": orig["id"]})
        ev = {"type": "message.deleted", "message_id": orig["id"]}
        assert a.receive_json() == ev and b.receive_json() == ev

        a.send_json({"type": "message.delete", "message_id": orig["id"]})
        assert a.receive_json()["code"] == "not_found"

        send(b, "reply to deleted", reply_to_id=orig["id"])
        assert b.receive_json()["error"]["code"] == "reply_not_found"

    row = sql("SELECT is_deleted, deleted_at FROM messages WHERE id=:i", {"i": orig["id"]})[0]
    assert row["is_deleted"] is True and row["deleted_at"] is not None

    hist = app_client.get(f"/rooms/{rid}/messages", headers=auth(room["alice"])).json()["messages"]
    assert orig["id"] not in [m["id"] for m in hist]
    r = next(m for m in hist if m["id"] == reply["id"])
    assert r["reply_to"] == {"id": orig["id"], "deleted": True}


def test_cannot_delete_system_or_ai_messages(app_client, room):
    rid = room["room_id"]
    sys_id = sql("SELECT id FROM messages WHERE room_id=:r AND sender_type='system'",
                 {"r": rid})[0]["id"]
    with app_client.websocket_connect(ws_url(rid, room["alice"])) as a:
        a.receive_json()
        a.send_json({"type": "message.delete", "message_id": str(sys_id)})
        assert a.receive_json()["code"] == "forbidden"


def test_member_leaving_mid_session_is_closed(app_client, room):
    rid = room["room_id"]
    with app_client.websocket_connect(ws_url(rid, room["alice"])) as a:
        a.receive_json()
        sql("UPDATE group_members SET member_status='left' WHERE user_id=:u", {"u": room["alice"]})
        send(a, "still here?")
        with pytest.raises(WebSocketDisconnect) as exc:
            a.receive_json()
        assert exc.value.code == 4403


def test_history_pagination(app_client, room):
    rid = room["room_id"]
    with app_client.websocket_connect(ws_url(rid, room["alice"])) as a:
        a.receive_json()
        for i in range(7):
            send(a, f"m{i}")
            a.receive_json()
    h = auth(room["bob"])
    seen, cursor = [], None
    while True:
        q = "?limit=3" + (f"&before={cursor}" if cursor else "")
        page = app_client.get(f"/rooms/{rid}/messages{q}", headers=h).json()
        seen += [m["text"] for m in page["messages"]]
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert seen == [f"m{i}" for i in reversed(range(7))] + ["Room created"]
    assert app_client.get(f"/rooms/{rid}/messages?before=garbage", headers=h).status_code == 400
    assert app_client.get(f"/rooms/{rid}/messages?limit=500", headers=h).status_code == 422


def test_rooms_list_and_detail(app_client, room):
    rid = room["room_id"]
    with app_client.websocket_connect(ws_url(rid, room["alice"])) as a:
        a.receive_json()
        send(a, "latest")
        a.receive_json()
    rooms = app_client.get("/rooms", headers=auth(room["bob"])).json()["rooms"]
    mine = next(r for r in rooms if r["id"] == str(rid))
    assert mine["last_message"]["text"] == "latest"

    detail = app_client.get(f"/rooms/{rid}", headers=auth(room["bob"])).json()
    names = sorted(m["display_name"] for m in detail["members"])
    assert names == ["Alice", "Bob"]
    assert set(detail["members"][0]) == {"user_id", "display_name"}  # no email etc.

    outsider = make_user()
    assert app_client.get("/rooms", headers=auth(outsider)).json() == {"rooms": []}
    assert app_client.get(f"/rooms/{rid}/messages", headers=auth(outsider)).status_code == 403


def test_server_ping_and_idle_timeout(room):
    settings = make_settings(DATABASE_URL=DB_URL, WS_PING_INTERVAL_S="0.2", WS_IDLE_TIMEOUT_S="0.7")
    app = create_app(settings)
    with TestClient(app) as c:
        app.state.db = app_db()
        with c.websocket_connect(ws_url(room["room_id"], room["alice"])) as ws:
            assert ws.receive_json()["type"] == "ready"
            assert ws.receive_json() == {"type": "ping"}
            ws.send_json({"type": "pong"})  # refreshes idle timer
            with pytest.raises(WebSocketDisconnect) as exc:
                while True:
                    ws.receive_json()
            assert exc.value.code == 4408


# ---------------------------------------------------------------- shared helpers (Batch 2)
def recv_type(ws, typ, limit=50):
    """Receive frames until one of type `typ` arrives (other frames are skipped)."""
    for _ in range(limit):
        f = ws.receive_json()
        if f.get("type") == typ:
            return f
    raise AssertionError(f"no {typ} frame; last={f}")


def say(ws, text, **extra):
    send(ws, text, **extra)
    ack = recv_type(ws, "ack")
    assert "message" in ack, ack
    return ack["message"]


def test_app_runs_as_restricted_role(app_client):
    async def go():
        db = app_db()
        try:
            async with db.sessionmaker() as s:
                await s.execute(text("SELECT email FROM users"))
        finally:
            await db.engine.dispose()

    with pytest.raises(Exception, match="permission denied"):
        asyncio.run(go())


# ---------------------------------------------------------------- Phase 4: threads
def test_threads_send_validate_and_summaries(app_client, room):
    rid = room["room_id"]
    carol, dave = make_user("Carol"), make_user("Dave")
    add_member(room["gid"], carol)
    add_member(room["gid"], dave)
    with app_client.websocket_connect(ws_url(rid, room["alice"])) as a, \
            app_client.websocket_connect(ws_url(rid, room["bob"])) as b:
        a.receive_json(), b.receive_json()
        root = say(a, "thread root")
        other = say(a, "another main message")

        r1 = say(b, "first reply", thread_root_id=root["id"], reply_to_id=root["id"])
        assert r1["thread_root_id"] == root["id"]
        assert recv_type(a, "message.new")["message"]["id"] == r1["id"]
        upd = recv_type(a, "thread.updated")
        assert upd["root_id"] == root["id"] and upd["reply_count"] == 1
        assert recv_type(b, "thread.updated")["reply_count"] == 1

        # one level only
        send(b, "nested", thread_root_id=r1["id"])
        assert recv_type(b, "ack")["error"]["code"] == "invalid_thread"
        # reply targets must be in the same context
        send(b, "cross", thread_root_id=root["id"], reply_to_id=other["id"])
        assert recv_type(b, "ack")["error"]["code"] == "invalid_reply"
        send(b, "main reply to thread msg", reply_to_id=r1["id"])
        assert recv_type(b, "ack")["error"]["code"] == "invalid_reply"
        send(b, "unknown root", thread_root_id=str(uuid.uuid4()))
        assert recv_type(b, "ack")["error"]["code"] == "thread_root_not_found"

        say(a, "second reply", thread_root_id=root["id"], reply_to_id=r1["id"])

    for who in (carol, dave):
        with app_client.websocket_connect(ws_url(rid, who)) as w:
            w.receive_json()
            say(w, "me too", thread_root_id=root["id"])

    h = auth(room["bob"])
    main = app_client.get(f"/rooms/{rid}/messages", headers=h).json()["messages"]
    assert all(m["thread_root_id"] is None for m in main)
    rm = next(m for m in main if m["id"] == root["id"])
    assert rm["thread"]["reply_count"] == 4
    # first three repliers, in order of their first reply
    assert rm["thread"]["participant_ids"] == [str(room["bob"]), str(room["alice"]), str(carol)]
    assert next(m for m in main if m["id"] == other["id"])["thread"] is None

    texts, cursor = [], None
    while True:
        q = "?limit=3" + (f"&after={cursor}" if cursor else "")
        page = app_client.get(f"/rooms/{rid}/threads/{root['id']}/messages{q}", headers=h).json()
        assert page["root"]["id"] == root["id"] and page["root"]["deleted"] is False
        texts += [m["text"] for m in page["messages"]]
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert texts == ["first reply", "second reply", "me too", "me too"]

    # a thread reply is not itself a root
    bad = app_client.get(f"/rooms/{rid}/threads/{r1['id']}/messages", headers=h)
    assert bad.status_code == 404
    outsider = make_user()
    r = app_client.get(f"/rooms/{rid}/threads/{root['id']}/messages", headers=auth(outsider))
    assert r.status_code == 403


def test_thread_reply_delete_sends_thread_updated(app_client, room):
    rid = room["room_id"]
    with app_client.websocket_connect(ws_url(rid, room["alice"])) as a:
        a.receive_json()
        root = say(a, "root")
        reply = say(a, "reply", thread_root_id=root["id"])
        recv_type(a, "thread.updated")
        a.send_json({"type": "message.delete", "message_id": reply["id"]})
        recv_type(a, "message.deleted")
        upd = recv_type(a, "thread.updated")
        assert upd == {"type": "thread.updated", "root_id": root["id"], "reply_count": 0,
                       "last_reply_at": None}


@pytest.mark.parametrize("mode", ["keep", "hide"])
def test_thread_root_deleted(room, mode):
    rid = room["room_id"]
    with client_for(THREAD_REPLIES_ON_ROOT_DELETE=mode) as c:
        with c.websocket_connect(ws_url(rid, room["alice"])) as a:
            a.receive_json()
            root = say(a, "root")
            say(a, "reply", thread_root_id=root["id"])
            a.send_json({"type": "message.delete", "message_id": root["id"]})
            recv_type(a, "message.deleted")
            send(a, "late reply", thread_root_id=root["id"])
            assert recv_type(a, "ack")["error"]["code"] == "thread_root_not_found"
        r = c.get(f"/rooms/{rid}/threads/{root['id']}/messages", headers=auth(room["bob"]))
        if mode == "keep":
            assert r.status_code == 200
            body = r.json()
            assert body["root"] == {"id": root["id"], "deleted": True}
            assert [m["text"] for m in body["messages"]] == ["reply"]
        else:
            assert r.status_code == 404
        main = c.get(f"/rooms/{rid}/messages", headers=auth(room["bob"])).json()["messages"]
        assert root["id"] not in [m["id"] for m in main]


# ---------------------------------------------------------------- Phase 5: reactions
THUMBS = "\U0001f44d"


def test_reactions_add_remove_and_aggregation(room):
    rid = room["room_id"]
    with client_for(WS_RATE_LIMIT_COUNT="1000") as c:
        with c.websocket_connect(ws_url(rid, room["alice"])) as a, \
                c.websocket_connect(ws_url(rid, room["bob"])) as b:
            a.receive_json(), b.receive_json()
            msg = say(a, "react to me")
            recv_type(b, "message.new")

            def react(ws, emoji, op="add"):
                ws.send_json({"type": f"reaction.{op}", "message_id": msg["id"], "emoji": emoji})

            react(a, THUMBS)
            ev = recv_type(a, "reaction.updated")
            assert ev == {"type": "reaction.updated", "message_id": msg["id"], "emoji": THUMBS,
                          "count": 1, "user_ids": [str(room["alice"])]}
            assert recv_type(b, "reaction.updated") == ev
            react(b, THUMBS)
            assert recv_type(a, "reaction.updated")["count"] == 2
            react(a, THUMBS)  # re-adding is a no-op
            assert recv_type(a, "reaction.updated")["count"] == 2
            react(a, THUMBS, "remove")
            ev = recv_type(a, "reaction.updated")
            assert ev["count"] == 1 and ev["user_ids"] == [str(room["bob"])]
            react(a, THUMBS)
            ev = recv_type(a, "reaction.updated")
            assert ev["user_ids"] == [str(room["bob"]), str(room["alice"])]

            for bad in ("a b", "x" * 33, " " + THUMBS):
                react(a, bad)
                assert recv_type(a, "error")["code"] == "bad_emoji"

            for i in range(19):  # thumbs + 19 = 20 distinct
                react(a, f"e{i}")
                recv_type(a, "reaction.updated")
            react(b, "one-too-many")
            assert recv_type(b, "error")["code"] == "too_many_reactions"
            react(b, "e0")  # an existing emoji is still fine
            assert recv_type(b, "reaction.updated")["count"] == 2

        rows = sql("SELECT count(*) AS n FROM message_reactions WHERE message_id=:m",
                   {"m": msg["id"]})
        assert rows[0]["n"] == 22  # 2 thumbs + 19 + bob e0; alice thumbs row reused, not deleted

        hist = c.get(f"/rooms/{rid}/messages", headers=auth(room["bob"])).json()["messages"]
        m = next(x for x in hist if x["id"] == msg["id"])
        thumbs = next(r for r in m["reactions"] if r["emoji"] == THUMBS)
        assert thumbs["count"] == 2 and len(m["reactions"]) == 20


# ---------------------------------------------------------------- Phase 6: AI agent
class FakeLlm:
    def __init__(self, reply="Hello group! What got you into this?", verdict="NOT_READY"):
        self.reply = reply
        self.verdict = verdict
        self.fail = False
        self.calls: list[tuple[str, str]] = []

    async def generate(self, system: str, prompt: str) -> str:
        self.calls.append((system, prompt))
        if self.fail:
            raise RuntimeError("model down")
        return self.verdict if "READY or NOT_READY" in system else self.reply


AI_ON = dict(
    AI_ENABLED="true",
    AI_QUIET_START_HOUR="0",
    AI_QUIET_END_HOUR="0",  # quiet hours off unless a test turns them on
    AI_MAX_PER_MINUTE="100",
    AI_SCAN_INTERVAL_S="3600",  # tests call scan_once() directly
)


@contextlib.contextmanager
def ai_client(llm, **overrides):
    with client_for(llm=llm, **{**AI_ON, **overrides}) as c:
        yield c


def drain(c):
    c.portal.call(c.app.state.ai_worker.drain)


def scan(c):
    n = c.portal.call(c.app.state.ai_worker.scan_once)
    drain(c)
    return n


def ai_messages(room_id):
    return sql(
        "SELECT id, message_type, thread_root_id, reply_to_message_id FROM messages "
        "WHERE room_id=:r AND sender_type='ai_agent' ORDER BY created_at",
        {"r": room_id},
    )


def ai_state(room_id):
    return sql("SELECT * FROM room_ai_states WHERE room_id=:r", {"r": room_id})[0]


def ai_group():
    gid = make_group()
    alice, bob = make_user("Alice"), make_user("Bob")
    add_member(gid, alice)
    add_member(gid, bob)
    return gid, alice, bob


def test_ai_icebreaker_on_room_creation():
    llm = FakeLlm()
    gid, alice, _bob = ai_group()
    with ai_client(llm) as c:
        rid = internal_post(c, gid).json()["room_id"]
        drain(c)
        assert [m["message_type"] for m in ai_messages(rid)] == ["icebreaker"]
        st = ai_state(rid)
        assert st["first_prompt_sent"] is True and st["conversation_stage"] == "warm_up"
        assert st["last_ai_message_at"] is not None
        # idempotent: a second create or a scanner pass does not post again
        internal_post(c, gid)
        scan(c)
        drain(c)
        assert len(ai_messages(rid)) == 1
        hist = c.get(f"/rooms/{rid}/messages", headers=auth(alice)).json()["messages"]
        ai = hist[0]
        assert ai["sender_type"] == "ai_agent" and ai["sender_id"] is None
        assert ai["message_type"] == "icebreaker" and ai["text"] == llm.reply


def test_ai_prompt_privacy_and_context():
    llm = FakeLlm()
    gid, alice, bob = ai_group()
    sql("UPDATE users SET city='Tbilisi', latitude=41.7, email='secret-alice@example.com' "
        "WHERE id=:u", {"u": alice})
    topic = sql("INSERT INTO interests (slug, label) VALUES (:s, 'Board games') RETURNING id",
                {"s": uuid.uuid4().hex})[0]["id"]
    sql("UPDATE match_groups SET topic_id=:t, goal_type='friends' WHERE id=:g",
        {"t": topic, "g": gid})
    for uid in (alice, bob):
        sql("INSERT INTO user_languages (user_id, language_code) VALUES (:u, 'ka')", {"u": uid})
    with ai_client(llm) as c:
        rid = internal_post(c, gid).json()["room_id"]
        drain(c)
    system, prompt = llm.calls[0]
    assert "Board games" in prompt and "friends" in prompt and "'ka'" in system
    assert "Alice" in prompt and "Bob" in prompt
    blob = system + prompt
    for secret in ("secret-alice", "Tbilisi", "41.7", "2000-01-01", "example.com"):
        assert secret not in blob
    assert len(ai_messages(rid)) == 1


def test_ai_mention_replies_in_same_context():
    llm = FakeLlm(reply="Happy to help!")
    gid, alice, _bob = ai_group()
    with ai_client(llm) as c:
        rid = internal_post(c, gid).json()["room_id"]
        drain(c)
        with c.websocket_connect(ws_url(rid, alice)) as a:
            a.receive_json()
            root = say(a, "root message")
            q = say(a, "hey @AI what should we do?", thread_root_id=root["id"])
            drain(c)
            new = recv_type(a, "message.new")["message"]
            assert new["sender_type"] == "ai_agent" and new["thread_root_id"] == root["id"]
            assert new["reply_to"]["id"] == q["id"]
            assert recv_type(a, "thread.updated")["reply_count"] == 2
            # main-chat mention -> main-chat reply; an e-mail address is not a mention
            say(a, "mail me at someone@ai.com")
            drain(c)
            say(a, "@ai you there?")
            drain(c)
        msgs = ai_messages(rid)
        assert [m["thread_root_id"] for m in msgs[1:]] == [uuid.UUID(root["id"]), None]
        thread_prompt = next(p for s, p in llm.calls if "in a thread" in p)
        assert "root message" in thread_prompt


def test_ai_disabled_room_and_failures_are_silent():
    llm = FakeLlm()
    gid, alice, _bob = ai_group()
    with ai_client(llm) as c:
        rid = internal_post(c, gid).json()["room_id"]
        drain(c)
        sql("UPDATE chat_rooms SET ai_enabled=false WHERE id=:r", {"r": rid})
        with c.websocket_connect(ws_url(rid, alice)) as a:
            a.receive_json()
            calls = len(llm.calls)
            say(a, "@AI hello?")
            drain(c)
            assert len(llm.calls) == calls  # disabled: nothing is sent to the model
            sql("UPDATE chat_rooms SET ai_enabled=true WHERE id=:r", {"r": rid})
            llm.fail = True
            say(a, "@AI are you broken?")
            drain(c)
            assert say(a, "still chatting")["text"] == "still chatting"
        assert len(ai_messages(rid)) == 1  # just the icebreaker


def test_ai_quiet_hours_then_scanner_retries_icebreaker():
    llm = FakeLlm()
    gid, _alice, _bob = ai_group()
    with ai_client(llm, AI_QUIET_START_HOUR="0", AI_QUIET_END_HOUR="24") as c:
        rid = internal_post(c, gid).json()["room_id"]
        drain(c)
        assert ai_messages(rid) == [] and llm.calls == []
        assert ai_state(rid)["first_prompt_sent"] is False
        c.app.state.ai_worker.agent.s.ai_quiet_end_hour = 0  # morning comes
        assert scan(c) >= 1
        assert [m["message_type"] for m in ai_messages(rid)] == ["icebreaker"]


def test_ai_rate_limits():
    llm = FakeLlm()
    gid, alice, _ = ai_group()
    with ai_client(llm, AI_MAX_PER_MINUTE="1") as c:
        rid = internal_post(c, gid).json()["room_id"]
        drain(c)
        with c.websocket_connect(ws_url(rid, alice)) as a:
            a.receive_json()
            say(a, "@AI quick question")
            drain(c)
        assert len(ai_messages(rid)) == 1  # a second AI message within a minute is skipped
    gid2, alice2, _ = ai_group()
    with ai_client(llm, AI_MAX_PER_DAY="2") as c:
        rid2 = internal_post(c, gid2).json()["room_id"]
        drain(c)
        with c.websocket_connect(ws_url(rid2, alice2)) as a:
            a.receive_json()
            for i in range(3):
                say(a, f"@AI question {i}")
                drain(c)
        assert len(ai_messages(rid2)) == 2


def test_ai_silence_reengages_once_per_silent_period():
    llm = FakeLlm()
    gid, alice, _ = ai_group()
    with ai_client(llm, AI_SILENCE_S="0") as c:
        rid = internal_post(c, gid).json()["room_id"]
        drain(c)
        scan(c)
        assert len(ai_messages(rid)) == 1  # the AI spoke last: nothing to do
        with c.websocket_connect(ws_url(rid, alice)) as a:
            a.receive_json()
            say(a, "anyone?")
            drain(c)
        scan(c)
        scan(c)
        assert [m["message_type"] for m in ai_messages(rid)] == ["icebreaker", "text"]
    with ai_client(llm, AI_SILENCE_S="7200") as c:
        with c.websocket_connect(ws_url(rid, alice)) as a:
            a.receive_json()
            say(a, "hello again")
            drain(c)
        scan(c)
        assert len(ai_messages(rid)) == 2  # not silent for 2 h yet


def test_ai_meetup_proposal_after_15_messages():
    llm = FakeLlm(reply="How about a cafe on Saturday afternoon or Sunday morning?")
    gid, alice, _ = ai_group()
    with ai_client(llm, WS_RATE_LIMIT_COUNT="1000") as c:
        rid = internal_post(c, gid).json()["room_id"]
        drain(c)
        with c.websocket_connect(ws_url(rid, alice)) as a:
            a.receive_json()
            for i in range(14):
                say(a, f"chat {i}")
            drain(c)
            assert ai_state(rid)["conversation_stage"] == "warm_up"
            assert any("READY" in s for s, _ in llm.calls)  # judged once, at 10 messages
            say(a, "chat 14")
            drain(c)
            assert ai_messages(rid)[-1]["message_type"] == "meetup_proposal"
            assert ai_state(rid)["conversation_stage"] == "meetup_prompt"
            say(a, "more chat")
            drain(c)
            assert len(ai_messages(rid)) == 2  # no second proposal
            say(a, "@AI sounds good")
            drain(c)
        assert ai_state(rid)["conversation_stage"] == "idle"
    row = sql("SELECT meetup_scheduled_at FROM match_groups WHERE id=:g", {"g": gid})[0]
    assert row["meetup_scheduled_at"] is None  # chat never writes match_groups


def test_ai_readiness_judgment_can_trigger_meetup_early():
    llm = FakeLlm(verdict="READY")
    gid, alice, _ = ai_group()
    with ai_client(llm, WS_RATE_LIMIT_COUNT="1000") as c:
        rid = internal_post(c, gid).json()["room_id"]
        drain(c)
        with c.websocket_connect(ws_url(rid, alice)) as a:
            a.receive_json()
            for i in range(10):
                say(a, f"chat {i}")
            drain(c)
        assert [m["message_type"] for m in ai_messages(rid)] == ["icebreaker", "meetup_proposal"]
