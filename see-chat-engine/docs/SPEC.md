# SEE Chat Engine: Specification (v1)

Status: draft · Updated: 2026-11-28

## 1. What this service is
A real-time group chat for the groups (2–6 people) that Matching puts together. It runs on its own VPS. It only reads and writes rows in the shared PostgreSQL database, as role `see_chat`, which has no DELETE permission. The schema is owned by the See-Hackathon repo.

**Out of scope for chat:** login and registration (the main backend handles them), matching, and schema changes.

## 2. MVP scope

| Feature | MVP | Notes |
|---|---|---|
| Send messages + history | ✅ | Cursor pagination on `(created_at, id)` |
| Reply (quoted, in the main chat) | ✅ | `reply_to_message_id` |
| Threads (Slack-style) | ✅ | New column `thread_root_id` (§6) |
| Delete (soft delete) | ✅ | Own messages only |
| Reactions | ✅ | `message_reactions` |
| AI agent | ✅ | Icebreaker, @AI, re-engage after 2 h of silence, meetup proposal |
| Room creation, called by the backend | ✅ | `POST /internal/rooms` |
| Editing | ⏳ later | `edited_at` already exists |
| Read receipts | ⏳ later | `message_read_receipts`, `last_read_message_id` |
| Typing / online | ⏳ later | |

## 3. Architecture
```
App ──HTTPS (REST)──┐
App ──WSS───────────┤
                    ▼
        nginx :443 → uvicorn 127.0.0.1:8002 (see-chat)
                    │                   │
   Main backend ──HTTPS /internal/*     ├── Gemini API (AI agent)
                    ▼
              PostgreSQL (SSL)
```
- **REST** serves the room list, history and threads. This keeps load off the WebSocket and makes caching simple.
- **WebSocket:** one socket per room. All actions (send, delete, react) and all real-time events go over it.
- One process on one VPS. The ConnectionManager interface leaves room to move to Redis or LISTEN/NOTIFY later.

## 4. Authentication
- Login lives in the main backend, which issues a JWT. Chat only verifies the token locally: signature, `exp`, `iss` and `aud`. `sub` = `users.id`.
- REST sends the token as an `Authorization: Bearer <jwt>` header. WebSocket sends it as `?token=<jwt>`; strip the query string from nginx logs.
- WebSocket close codes: `4401` for an invalid token, `4403` when the user isn't a member of the room.
- **Membership rule:** the room has `is_deleted=false`, and the user is in `group_members` with `consent_status='accepted'`, `member_status='active'` and `is_deleted=false`. Checked on connect and on every REST request.
- ⚠️ **To agree with the main backend developer:** the algorithm (recommended: EdDSA or RS256 with a public key or JWKS), the `iss` and `aud` values, and the token lifetime.

## 5. Messages

### 5.1 Types
| sender_type | message_type | Created by |
|---|---|---|
| `user` | `text` | A member |
| `ai_agent` | `icebreaker`, `text`, `meetup_proposal` | The AI agent (`sender_id = NULL`) |
| `system` | `system` | The service (e.g. "room created") |

### 5.2 Rules
- Text is encrypted with AES-256-GCM, with `room_id` as the AAD. Text is limited to 4000 characters, and empty messages are rejected.
- **Reply:** `reply_to_message_id` points to a message in the same room and the same context (the main chat or the same thread). If the original was deleted, the client gets `reply_to: {id, deleted: true}` with no text.
- **Delete:** only the author can delete a message: `is_deleted=true`, `deleted_at=now()`. Every read filters out deleted messages. Users can't delete AI or system messages.
- **Idempotency:** the client sends a `client_msg_id` (UUID) with every send. The server returns it in the ACK so the client can replace its optimistic message. ⚠️ Full duplicate protection would need a DB column; in the MVP, protection is per socket only.

### 5.3 Reactions
- One reaction per user per emoji (PK `message_id, user_id, emoji`).
- **Add:** `INSERT ... ON CONFLICT DO UPDATE SET is_deleted=false`. **Remove:** `is_deleted=true`.
- An emoji is at most 32 characters. MVP limit: 20 distinct emoji per message.

## 6. Threads (Slack-style)
- **New column:** `messages.thread_root_id UUID NULL` (migration: `docs/tasks/0002-message-threads.md`).
- `thread_root_id IS NULL` means the message is in the main chat. If it's set, the message is a reply in that thread.
- Threads are one level deep: the root must be a main-chat message, and there are no threads inside threads.
- **Reply inside a thread:** `reply_to_message_id` must point to a message in the same thread (or the root itself).
- **In the main chat,** each root carries `thread: {reply_count, last_reply_at, participant_ids[≤3]}`, computed by query.
- **When the root is deleted:** the root disappears from history. ⚠️ Are the thread replies still reachable via `GET .../threads/{root_id}`? → **Open question, §11.**
- The AI agent posts in a thread only when it's mentioned with @AI inside that thread.

## 7. API

### 7.1 REST (`Authorization: Bearer`)
| Method | Path | Description |
|---|---|---|
| GET | `/rooms` | My active rooms + the last message in each |
| GET | `/rooms/{room_id}` | Room info + members (`display_name`) |
| GET | `/rooms/{room_id}/messages?before=<cursor>&limit=50` | Main-chat history (newest first) |
| GET | `/rooms/{room_id}/threads/{root_id}/messages?after=<cursor>&limit=50` | Thread replies (oldest first) |

The cursor is opaque base64 of `created_at|id`. Lookups use the `idx_messages_room_created_id` index.

### 7.2 Internal (main backend / Matching → chat)
`POST /internal/rooms` `{group_id}` → `{room_id, created}`
- **Authentication:** `X-SEE-Timestamp` + `X-SEE-Signature` = HMAC-SHA256(`INTERNAL_API_SECRET`, `timestamp + "." + body`), within a ±5 min window. nginx allows only the backend's IP.
- **Idempotent:** if a room already exists for this `group_id` (`UNIQUE group_id`), the existing room is returned.
- **In one transaction:** `chat_rooms` + `room_ai_states` + a system message. The AI icebreaker job is queued (§8).
- **Precondition:** `match_groups.status='active'` and `is_deleted=false`.

### 7.3 WebSocket: `wss://<host>/ws/rooms/{room_id}?token=<jwt>`
Every frame is JSON: `{"type": ..., ...}`.

**Client → server**
| type | Fields |
|---|---|
| `message.send` | `client_msg_id`, `text`, `reply_to_id?`, `thread_root_id?` |
| `message.delete` | `message_id` |
| `reaction.add` / `reaction.remove` | `message_id`, `emoji` |
| `ping` | — |

**Server → client**
| type | When |
|---|---|
| `ready` | After connecting: `{room_id, user_id}`. History comes over REST |
| `ack` | `{client_msg_id, message}` or `{client_msg_id, error}` |
| `message.new` | A new message (including AI messages and thread replies, with `thread_root_id`) |
| `message.deleted` | `{message_id}` |
| `thread.updated` | `{root_id, reply_count, last_reply_at}` |
| `reaction.updated` | `{message_id, emoji, count, user_ids}` |
| `error` | `{code, detail}` |
| `pong` | — |

**Limits:** 10 messages per 10 s per socket; frames ≤ 16 KB. The server pings every 30 s; idle timeout is 90 s.

## 8. AI agent
- **Provider:** Google Gemini API, free tier, a Flash-class model. SDK: `google-genai`. Config: `GEMINI_API_KEY`, `GEMINI_MODEL`.
- ⚠️ **Decision taken:** on the free tier, Google may use the data it receives. The privacy policy must tell users that, in rooms with AI enabled, message text is sent to a third party. `chat_rooms.ai_enabled=false` turns the AI off completely.
- **Language:** the group's language, meaning the most common shared language in `user_languages`. If there's no shared language, the language of the last 20 messages.
- **Context:** the group's topic (`match_groups.topic_id` → `interests.label`), `goal_type`, and the decrypted text of the last 30 messages (with `display_name`s). Email, age and location are never sent.

| Trigger | Behavior | `room_ai_states` |
|---|---|---|
| Room created | Icebreaker (`message_type='icebreaker'`) | `first_prompt_sent=true`, stage → `warm_up` |
| `@AI` in a message | Reply in the same context (main chat or thread) | `last_ai_message_at` |
| 2 h of silence | One re-engagement: a new question | Once per silent period |
| In `warm_up`, ≥ 15 user messages, or the AI judges the group is ready | `meetup_proposal`: a type of place and time options | stage → `meetup_prompt`, then `idle` |

- **Execution:** an in-process background worker (asyncio queue), plus a silence scanner every 5 min. It doesn't post at night (00:00–08:00, in the group's time zone or UTC+4).
- **Limits:** at most 1 AI message per room per minute and 20 per day. Exponential backoff on 429; on failure it skips silently and never blocks the chat.
- **The meetup proposal** is only a chat message. Chat doesn't write to `match_groups`.

## 9. Security and data
- **Soft delete only;** every read goes through `not_deleted(...)`.
- Message text is never written to logs.
- `ENCRYPTION_KEY`, `INTERNAL_API_SECRET`, `GEMINI_API_KEY` and the JWT public key live only in `.env` (chmod 600).
- `ALLOWED_ORIGINS` is required in production.

## 10. Phases

| # | Phase | Deliverable / acceptance criteria | Depends on |
|---|---|---|---|
| 0 | Initialization | ✅ Done (`dabee73`) | — |
| 1 | Foundation: auth + membership + WS | JWT verification (with a dev mode until the backend is ready), 4401/4403, ConnectionManager, WS protocol skeleton, ping/pong, rate limit. Tests against a test DB | — |
| 2 | Messages | Send + ACK + broadcast, REST history with cursors, reply, soft delete, encryption | 1 |
| 3 | Room creation | `POST /internal/rooms` with HMAC, idempotent, system message | 1 |
| 4 | Threads | thread_root_id, thread REST, `thread.updated`, root metadata | 2, **migration 0002** |
| 5 | Reactions | Add/remove upsert, `reaction.updated`, aggregation in history | 2 |
| 6 | AI agent | Gemini integration, icebreaker, @AI, silence, meetup, limits | 2, 3 |
| 7 | Production | VPS deploy, TLS, logs, health monitoring, load test (≈ 200 concurrent sockets), runbook | 1–6 |

**After the MVP:** editing → read receipts → typing/online → push notifications → key rotation → horizontal scaling.

## 11. Open questions
1. JWT details from the main backend: algorithm, key or JWKS, `iss`, `aud`, lifetime.
2. Who calls `POST /internal/rooms`: the main backend or Matching? We need their IP and a shared `INTERNAL_API_SECRET`.
3. What happens to thread replies when the root is deleted: is everything hidden, or do the replies stay?
4. What happens to a room when the group becomes `dissolved`/`completed`, or a member is `left`: read-only, or closed?
5. Key rotation: a key-version column, or a version byte in the ciphertext. Decide before real data builds up.
6. Privacy policy wording about the AI and the Gemini free tier.
