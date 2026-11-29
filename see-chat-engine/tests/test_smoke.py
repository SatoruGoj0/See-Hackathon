import uuid

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from see_chat.main import create_app


@pytest.fixture
def client(settings):
    with TestClient(create_app(settings)) as c:
        yield c


def test_health(client):
    assert client.get("/health").json()["status"] == "ok"


def test_health_db_unreachable_is_503(client):
    assert client.get("/health/db").status_code == 503


def test_rest_requires_bearer(client):
    assert client.get("/rooms").status_code == 401
    assert client.get("/rooms", headers={"Authorization": "Bearer nope"}).status_code == 401


@pytest.mark.parametrize("query", ["?token=bad", ""])
def test_ws_invalid_token_closes_4401(client, query):
    with client.websocket_connect(f"/ws/rooms/{uuid.uuid4()}{query}") as ws:
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_json()
    assert exc.value.code == 4401


def test_internal_rejects_bad_signature(client):
    r = client.post(
        "/internal/rooms",
        json={"group_id": str(uuid.uuid4())},
        headers={"X-SEE-Timestamp": "1", "X-SEE-Signature": "00"},
    )
    assert r.status_code == 401


def test_ws_db_unreachable_closes_1011(client):
    from see_chat.auth import DevJwtAuthenticator

    from .conftest import DEV_SECRET

    tok = DevJwtAuthenticator(DEV_SECRET).mint(uuid.uuid4())
    with client.websocket_connect(f"/ws/rooms/{uuid.uuid4()}?token={tok}") as ws:
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_json()
    assert exc.value.code == 1011
