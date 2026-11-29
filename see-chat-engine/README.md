# SEE chat engine

A standalone real-time group chat service for SEE. It runs on its own VPS and serves rooms for matched groups (2–6 people) over HTTPS and WSS.

```
[ App ] --HTTPS + WSS--> [ nginx :443 -> uvicorn 127.0.0.1:8002 (this repo) ] --SSL 5432--> [ DB server ]
                                ^ service-to-service HTTPS from the Matching Engine VPS
```

The DB schema is owned by [See-Hackathon](https://github.com/SatoruGoj0/See-Hackathon) (`migrations/0001_initial_schema.sql`). This service only reads and writes rows, as role `see_chat` (no DELETE).

## Layout
```
src/see_chat/
  main.py              app factory + `see-chat` entrypoint
  config.py            env settings (pydantic-settings), prod/dev guards
  db.py                async engine/session, not_deleted(), soft_delete()
  crypto.py            AES-256-GCM MessageCipher (room_id as AAD)
  models.py            ORM mappings of the existing tables (never create_all)
  auth.py              JWT verification (prod: EdDSA/RS256 + PEM/JWKS; dev: HS256) + Bearer dependency
  logging_filters.py   redacts ?token= and Bearer tokens from every log line
  realtime/manager.py  ConnectionManager interface + in-memory implementation
  realtime/protocol.py WS frame schemas, rate limiter, per-socket ACK cache
  services/            membership, messages (+threads), reactions, rooms
  ai/                  Gemini client + backoff, context (privacy), prompts, guardrails,
                       agent (triggers + stage machine), worker (queue + silence scanner)
  api/health.py        /health, /health/db
  api/rooms.py         GET /rooms, /rooms/{id}, /rooms/{id}/messages, /rooms/{id}/threads/{root}/messages
  api/internal.py      POST /internal/rooms (HMAC)
  api/ws.py            /ws/rooms/{room_id}?token=<jwt>
tests/                 unit tests (no DB) + test_db.py (needs TEST_DATABASE_URL; runs as a role
                       with the prod see_chat grants from tests/grants.sql)
deploy/                systemd unit, nginx (TLS + WSS) config, RUNBOOK.md
scripts/loadtest.py    N-socket WebSocket load test
```

## Conventions
- **Soft delete only.** Use `db.soft_delete(Model, ...)`, which sets `is_deleted` (and `deleted_at` where the table has it). Every read goes through `db.not_deleted(stmt, Model, ...)`.
- **Encrypted bodies.** Use `crypto.MessageCipher` with `room_id` as the AAD, so a ciphertext can't be moved to another room.
- **No schema changes here.** If you need a column, change it in See-Hackathon, then update `models.py`.

## Local development
Requires Python 3.12+.
```bash
python -m venv .venv
source .venv/bin/activate              # Windows: .venv\Scripts\activate
pip install -e ".[dev]"
cp .env.example .env                   # set DATABASE_URL and ENCRYPTION_KEY
see-chat                               # or: python -m see_chat
curl localhost:8002/health             # {"service":"see-chat","status":"ok",...}
curl localhost:8002/health/db          # 200 if the DB is reachable, otherwise 503
pytest                                 # unit tests; DB tests skip
```
Local dev without the main backend: set `ENV=dev`, `JWT_MODE=dev`, `JWT_DEV_SECRET=<anything>` and mint
a token with `DevJwtAuthenticator(secret).mint(user_id)`.

DB integration tests run in a throwaway schema of any Postgres you point them at:
```bash
docker run -d --rm --name see-chat-testpg -e POSTGRES_PASSWORD=postgres -p 55432:5432 postgres:16-alpine
TEST_DATABASE_URL=postgresql+asyncpg://postgres:postgres@127.0.0.1:55432/postgres pytest
```

## Deploy
See [deploy/RUNBOOK.md](deploy/RUNBOOK.md): install, TLS, systemd, health checks, logs, load test.

## Working assumptions for open questions (SPEC §11)
1. **JWT:** asymmetric (EdDSA or RS256) via `JWT_PUBLIC_KEY` or `JWT_JWKS_URL`; `exp`, `iss`, `aud`, `sub` required; `sub` = `users.id`. Dev HS256 mode only with `ENV=dev`.
2. **Who calls `/internal/rooms`:** irrelevant to the code; any caller with `INTERNAL_API_SECRET`. The IP allow-list lives in nginx.
3. **Thread replies after root delete:** configurable with `THREAD_REPLIES_ON_ROOT_DELETE`; default `keep`. The root leaves the main history; `GET /rooms/{id}/threads/{root_id}/messages` still returns the replies with a `root: {id, deleted: true}` stub. With `hide` it returns 404. In both modes, no new replies are accepted for a deleted root.
4. **Dissolved group / member left:** the membership check fails, so the room is closed for them (WS 4403, REST 403). An open socket is closed with 4403 on its next send/delete.
5. **Key rotation:** deferred; one key for every row.
6. **Privacy wording:** not code. The AI sends only the topic label, goal type, members' display names and the last 30 decrypted messages to Gemini (no email, age or location; `see_chat` can't read those columns anyway). `chat_rooms.ai_enabled=false` sends nothing.

Batch 2 assumptions (gaps in the spec):
- **`thread.updated`** is sent to the whole room after a thread reply is added or deleted.
- **Reactions** work on any non-deleted message in the room, including AI and system messages. The 20-emoji cap counts distinct live emoji; re-adding an existing emoji is always allowed.
- **AI language:** the language spoken by the most members (at least 2) in `user_languages`; otherwise the model is told to use the language of the recent messages.
- **Time zone:** no group/user tz column exists, so quiet hours use `AI_DEFAULT_TZ=Asia/Tbilisi` (UTC+4).
- **AI rate limits** are counted from `messages` (`sender_type='ai_agent'`), so they survive restarts. "Once per silent period" = re-engage only if the last main-chat message is a user's, older than `AI_SILENCE_S`, and newer than `last_ai_message_at`.
- **Meetup readiness:** at 15 user messages, or earlier if the model answers READY when asked at the 10th message. Stage `warm_up` → `meetup_prompt` on the proposal, then `idle` on the next AI message.
- **Icebreaker in quiet hours** is skipped and retried by the 5-minute scanner (`first_prompt_sent` stays false).
- **Dissolved/completed groups** get no AI messages.

Idempotency on `client_msg_id` is per socket only (SPEC §5.2).
