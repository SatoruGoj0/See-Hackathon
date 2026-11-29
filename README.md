# SEE (Social Exchange Experience)

> **Find your Space:** curated, intention-driven micro-groups of **4–6 compatible people** in Tbilisi, Georgia — guided by **SEEGuide** AI and seamlessly transitioning into real-world meetups at local **B2B Partner** venues.

Built for **Hack Days Georgia 2026** (*Agentic Consumer* track).

---

## Platform Architecture

SEE is split into decoupled services communicating over authenticated HTTP/WebSockets and a shared SSL-verified PostgreSQL database (with an isolated SQLite store inside the Matching Engine):

```text
  [ Web App (TanStack Start) / Android APK (Capacitor) ]
                          │
                          ▼  HTTPS
             [ Main Backend (landing/server, Hono) ]
              ├── Postgres DB (accounts, Spaces, feed, meetups, translation cache)
              ├── LLM Layer (SEEGuide AI concierge + Telegram/X-style translation)
              │
              ├──── HTTP ────► [ Matching Engine VPS (see-matching-engine-/) ]
              │                  FastAPI + NumPy + SQLite (<100ms for 200 users)
              │
              └─ HTTP / WS ──► [ Chat Engine VPS (see-chat-engine/) ]
                                 FastAPI + WebSockets + AES-256-GCM + AI Agent
                                 (falls back to Main Backend local-db when unset)

  [ PostgreSQL DB Server (migrations/, scripts/, server/) ]
   Port 5432 restricted via UFW + SSL verify-full to App / Chat / Matching IPs
```

---

## Repository Structure

```text
See-Hackathon/
├── landing/                     # Web App (TanStack Start / React) + API Server (Hono / Node 22) + Android Capacitor
│   ├── src/                     # Frontend routes (Onboarding, Spaces, Chat + @mentions, Feed, IRL Meetups, Translation, EN/KA/RU i18n)
│   ├── server/                  # Main Backend REST API, Postgres repository, SEEGuide AI concierge, Translation cache
│   ├── shared/                  # Shared Zod/validation schemas & types
│   ├── android/                 # Capacitor native Android wrapper (com.getseeapp.see)
│   └── docker-compose.yml       # Production stack: web (127.0.0.1:3000), api (127.0.0.1:8787), db (Postgres 17)
├── see-matching-engine-/        # 4-Stage Hybrid Space Matching Microservice (Python 3.11+, FastAPI, NumPy, SQLite)
├── see-chat-engine/             # Dedicated Real-Time Chat Core (Python 3.12+, FastAPI, WSS, AES-256-GCM, AI agent)
├── migrations/                  # Shared PostgreSQL schema migrations (0001..0003+)
├── scripts/                     # Migration runner (migrate.sh)
├── server/                      # Postgres roles, pg_hba.conf template, and UFW firewall script
└── .github/workflows/           # CI workflow building and publishing SEE Android APK to GitHub Releases
```

---

## Core Product Features

1. **4–6 Person Micro-Group Matching (`see-matching-engine-/` & `landing/server/`):**
   - Forms balanced Spaces for **`friendship`** (social energy + cultural mix) and **`collaboration`** (complementary roles: `tech`, `product`, `design`, `business`, `creative`).
   - Configurable minimum group size (`MATCHING_MIN_GROUP_SIZE=2` for agile matching/demos, `4–6` for full cohorts).
   - Enforces two-sided fairness, an anti-"fifth-wheel" `MinEdge` floor, stranding protection (`4+4` instead of `6+2`), 30-day co-participant cooldowns, and online learning from real-world check-ins.
   - Deduplicates identical member sets and places compatible newcomers directly into existing open Spaces (`< 6` members).
2. **Real-Time Encrypted Chat Core (`see-chat-engine/`) & `@mention` Tagging:**
   - Dedicated async WebSocket + REST chat engine (`see_chat`) using AES-256-GCM message encryption (`MessageCipher`), threaded replies, emoji reactions, HMAC-verified room creation, and an in-room Gemini AI facilitator with quiet hours (`Asia/Tbilisi`).
   - Telegram/WhatsApp-style **`@mention` member tagging** in Space Chat with live autocomplete, keyboard navigation, clickable `@Name` highlights, and `"Tagged you"` indicators.
3. **SEEGuide AI Concierge & Grounded Tbilisi Meetups:**
   - Generates structured compatibility cards (`why_together_cards`), group icebreakers (`seeguide_context`), and top-3 Tbilisi **B2B Partner** recommendations (cafes, coworkings, pottery studios, bouldering clubs, indie film & board-game lounges).
   - Proposes grounded meetup venues/events based on overlapping member availability (with a deterministic smart fallback when no LLM key is configured).
4. **IRL Meetups (Private Space Chat + Open Micro-Table Feed):**
   - Plan meetups inside Space Chat or browse/join open micro-tables in the Feed.
   - Free map/directions integration via OpenStreetMap + native **"Open in Google Maps"** deep links (zero billing keys required).
   - RSVP and IRL partner check-ins feed back into `POST /api/v1/feedback`, updating user `reliability_score` and learned preferences.
5. **Multilingual App (`EN` / `KA` / `RU`) & Telegram/X-Style Receiver Translation:**
   - Full interface localization in **English**, **Georgian**, and **Russian** (`landing/src/i18n/`).
   - Readers pick their target language (`EN` / `KA` / `RU`) and toggle auto-translate directly from **Feed**, **Space Chat**, or **Settings**, with one-tap inline `"Translate"` / `"Translate post"` on posts, comments, meetup cards, and chat messages, smart same-language skipping, and PostgreSQL caching (`translation_cache`).
6. **Android APK (`landing/android/`):**
   - Capacitor shell pointing at the live app (`https://app.getseeapp.com`) with native icon, splash screen, back-button handling, offline retry view, and external Maps intent support.

---

## Component Breakdown & Setup

### 1. Web App & Main Backend (`landing/`)

Runs the frontend (`web`), Hono API (`api`), and Postgres (`db`) via Docker Compose:

```bash
cd landing
cp .env.example .env
# Set POSTGRES_PASSWORD, APP_URL, MATCHING_ENGINE_URL, optional CHAT_SERVER_URL, and LLM keys (GEMINI_API_KEY / OPENAI_API_KEY)
docker compose up -d --build
```

- **Key Environment Variables (`landing/.env`):**
  - `APP_URL` / `ALLOWED_ORIGINS` — public URL and CORS origins
  - `MATCHING_ENGINE_URL` — URL of the Matching Engine VPS (e.g. `http://172.104.149.93` behind Nginx)
  - `MATCHING_ENGINE_API_KEY` / `MATCHING_ENGINE_TIMEOUT_MS` (default `5000`)
  - `MATCHING_MIN_GROUP_SIZE` — minimum group size (`2` default in `.env.example`, `4` for full cohorts)
  - `CHAT_SERVER_URL` / `CHAT_WS_URL` / `CHAT_SERVER_API_KEY` — external Chat VPS (if omitted, falls back cleanly to `local-db`)
  - `INTERNAL_API_KEY` — shared key protecting `/api/internal/*`
  - `GEMINI_API_KEY` / `GEMINI_MODEL` (default `gemini-2.5-flash`) / `OPENAI_API_KEY` — LLM concierge & translation providers

- **Tests & Build:**
  ```bash
  cd landing
  npm test
  npm run build
  npm run test:api
  ```

---

### 2. Dedicated Real-Time Chat Engine (`see-chat-engine/`)

Standalone Python 3.12+ real-time group chat service serving matched Spaces (`4–6` members) over **HTTPS** and **WSS** behind Nginx (`nginx :443 -> uvicorn 127.0.0.1:8002`), backed by the shared PostgreSQL DB as role `see_chat`.

#### Architecture & Modules (`see-chat-engine/src/see_chat/`)
- `main.py` — FastAPI app factory, `see-chat` CLI entrypoint, lifespan initialization for DB, JWT authenticator, `MessageCipher`, connection manager, and background AI worker
- `config.py` — Pydantic Settings with strict `ENV=prod` vs `ENV=dev` validation
- `crypto.py` — `MessageCipher` (**AES-256-GCM** using base64 32-byte `ENCRYPTION_KEY` with `room_id` as AAD)
- `auth.py` — Asymmetric JWT verification (`EdDSA` / `RS256` via `JWT_PUBLIC_KEY` or `JWT_JWKS_URL` in prod; `HS256` with `JWT_DEV_SECRET` in dev only)
- `db.py` & `models.py` — Async SQLAlchemy engine/session mapped strictly to existing tables (`soft_delete()` & `not_deleted()`; never issues `DELETE` or `create_all`)
- `realtime/manager.py` & `realtime/protocol.py` — In-memory WebSocket connection fan-out, sliding-window `RateLimiter`, per-socket `AckCache` idempotency on `client_msg_id`
- `services/` — Membership guards, room lookup & HMAC verification, messages/threaded replies, and emoji reactions (up to 20 distinct live emojis)
- `ai/` — In-room Gemini facilitator (`gemini-3.8-flash` default): privacy-filtered prompts (topic label, goal type, member display names, last 30 decrypted messages only), `Asia/Tbilisi` quiet hours (`00:00–08:00`), silence re-engagement scanner (`AI_SILENCE_S=7200`), and meetup-readiness stage machine (`warm_up` -> `meetup_prompt` -> `idle` around `AI_MEETUP_MIN_MESSAGES=15`)
- `logging_filters.py` — Redacts `?token=` query params and `Bearer` headers from logs; message plaintext is never logged

#### Key Endpoints & WebSocket Protocol
- **Health:** `GET /health` (liveness), `GET /health/db` (200 or 503)
- **REST (`rooms.py`):**
  - `GET /rooms`, `GET /rooms/{room_id}` (non-members receive `403` to prevent enumeration)
  - `GET /rooms/{room_id}/messages` (`?before=`, `?limit=`)
  - `GET /rooms/{room_id}/threads/{root_id}/messages` (`?after=`, `?limit=`; configurable `THREAD_REPLIES_ON_ROOT_DELETE=keep|hide`)
- **Internal (`internal.py`):**
  - `POST /internal/rooms` — HMAC-signed (`x-see-timestamp`, `x-see-signature`, `INTERNAL_API_SECRET`) `{ "group_id": "<uuid>" }`; creates the chat room and enqueues an AI icebreaker
- **WebSocket (`ws.py`):**
  - `wss://<host>/ws/rooms/{room_id}?token=<jwt>`
  - Client frames: `message.send` (`client_msg_id`, `text`, optional `reply_to_id` / `thread_root_id`), `message.delete`, `reaction.add`, `reaction.remove`, `ping`, `pong`
  - Server events & codes: `ready`, `ack`, `error`, `thread.updated`; custom close codes `4401` (invalid/expired token), `4403` (not an active member), `4408` (idle timeout), `1008` (origin not in `ALLOWED_ORIGINS`)

#### Local Setup, Tests & Production Deploy
```bash
cd see-chat-engine
python3.12 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
cp .env.example .env    # set DATABASE_URL (see_chat role) and 32-byte base64 ENCRYPTION_KEY

# Run locally (port 8002)
see-chat                # or: python -m see_chat
curl -s localhost:8002/health

# Unit tests (no DB required)
pytest

# Full DB integration tests (runs with see_chat grants in a temporary schema)
docker run -d --rm --name see-chat-testpg -e POSTGRES_PASSWORD=postgres -p 55432:5432 postgres:16-alpine
TEST_DATABASE_URL=postgresql+asyncpg://postgres:postgres@127.0.0.1:55432/postgres pytest

# Load test
python scripts/loadtest.py
```
For production deployment on Ubuntu/Debian (systemd unit, Nginx TLS/WSS config, IP allow-listing, and key generation), see [`see-chat-engine/deploy/RUNBOOK.md`](see-chat-engine/deploy/RUNBOOK.md). Note: run a **single** instance (`see-chat`), as live WebSocket connections and the AI queue are held in memory.

---

### 3. Central Matching Engine (`see-matching-engine-/`)

Lightweight CPU-only FastAPI microservice (< 150 MB RAM, < 100 ms matching for 200 users) combining **TorchRec**, **LightFM**, **Two-Tower + Annoy/NumPy**, **DLRM**, **Microsoft Recommenders**, and **Gorse** patterns across `app/` (`encoder.py`, `retriever.py`, `scorer.py`, `optimizer.py`, `explainer.py`, `feedback.py`, `storage.py`).

```bash
cd see-matching-engine-
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# Optional: seed 24 Tbilisi demo users + 8 B2B partners
python seed.py

# Run locally or via Docker
uvicorn app.main:app --host 0.0.0.0 --port 8000
# Docker:
docker build -t see-matching-engine .
docker run -d --name see-matching -p 127.0.0.1:8000:8000 -v see_data:/data --restart unless-stopped see-matching-engine
```

- **Key Endpoints:**
  - `GET /health` — pool & entity counts
  - `POST /api/v1/users` / `GET /api/v1/users/{user_id}` — user profile upsert (preserves learned online state)
  - `POST /api/v1/partners` / `GET /api/v1/partners?city=Tbilisi` — Tbilisi B2B partners
  - `POST /api/v1/spaces/match` — executes Stages 1–4 and forms compatible Spaces
  - `GET /api/v1/spaces/{space_id}` — UI-ready cards, `seeguide_context`, and top-3 partners
  - `POST /api/v1/feedback` — Stage 5 online updates (`partner_checkin`, `meetup_rsvp`, `space_rating_*`, `no_show`)
  - `GET /api/v1/debug/spaces/{space_id}` & `/api/v1/debug/users/{user_id}` — live pairwise $W_{ij}$ matrix & hybrid vectors
- **Run Tests:** `pytest -v` (10 automated tests covering cold-start safety, two-sided fairness, role balance, anti-fifth-wheel floor, stranding prevention, decay, and `<100ms` 200-user latency).

---

### 4. Shared PostgreSQL Database (`migrations/`, `scripts/`, `server/`)

```text
migrations/0001_initial_schema.sql             # Core tables and indexes
migrations/0002_message_threads.sql            # Thread replies in chat
migrations/0003_app_accounts_and_security.sql  # Sign-in (email+password or Google), age 16+, app tables, per-role rights
scripts/migrate.sh                             # Applies pending NNNN_name.sql migrations; records in schema_migrations
server/roles.sql                               # Creates database and roles (see_owner, see_chat, see_matching, see_app)
server/pg_hba.conf.example                     # Allow only app servers over SSL
server/firewall.sh                             # UFW: SSH + port 5432 only from app servers
```

> Append new `NNNN_name.sql` files only — never edit already-applied migrations (`migrate.sh` rejects other naming formats). Note: the web backend also manages its own schema migrations under `landing/server/migrations/`.

#### Database Conventions & Security
- **Soft delete only:** Every table has `is_deleted`. No service role has `DELETE`; foreign keys use `ON DELETE RESTRICT`.
- **Minimum age 16:** A trigger on `users.birth_date` rejects anyone under 16; `match_requests.preferred_min_age >= 16`.
- **Case-insensitive unique emails:** Unique index on `lower(email)` (`WHERE lower(email) = $1`).
- **Sign-in:** `password_hash` (`scrypt`) and/or `google_sub` (`is_demo` sample users have neither).
- **Encrypted payloads (AES-256-GCM with shared 32-byte key):**
  - `messages`: `body_encrypted` + `encryption_iv` (12B) + `encryption_tag` (16B) + `encryption_key_id`.
  - `users.bio_encrypted`: `IV (12B) || ciphertext || tag (16B)`, key in `bio_key_id`.
  - **Key rotation:** Add a new key ID for new writes while keeping old keys to decrypt existing rows.

#### Role Permissions (`0003`)
*(Column-level grants mean `SELECT *` on `users` is blocked for `see_chat` and `see_matching` — always query explicit columns.)*

| Role | Reads | Writes |
| --- | --- | --- |
| `see_chat` | `users` (id, name, avatar, flags only), groups, members, rooms, messages, reactions, receipts | messages, reactions, receipts, AI state, own read position |
| `see_matching` | `users` (profile fields; no email/password/bio), languages, interests, match requests, groups | match requests, groups, members, rooms |
| `see_app` | all web-facing tables | users, sessions, interests, Spaces, messages, posts, likes, comments, games |

#### DB Server Setup (Ubuntu, One-Time)
```bash
sudo apt install -y postgresql

# 1. Database, roles, and passwords
sudo -u postgres psql -f server/roles.sql
sudo -u postgres psql -c '\password see_owner'   # repeat for see_chat, see_matching, see_app

# 2. SSL CA + server cert (for verify-full)
openssl req -new -x509 -days 3650 -nodes -subj "/CN=SEE DB CA" -keyout ca.key -out root.crt
openssl req -new -nodes -subj "/CN=db.getseeapp.com" -keyout server.key -out server.csr
printf "subjectAltName=DNS:db.getseeapp.com,IP:<DB_IP>\n" > san.ext
openssl x509 -req -in server.csr -CA root.crt -CAkey ca.key -CAcreateserial -days 825 -extfile san.ext -out server.crt
sudo install -o postgres -m 600 server.key /etc/postgresql/<ver>/main/server.key
sudo install -o postgres -m 644 server.crt /etc/postgresql/<ver>/main/server.crt
# Configure postgresql.conf: listen_addresses = '*', ssl = on, ssl_cert_file, ssl_key_file
# Append server/pg_hba.conf.example to pg_hba.conf with real server IPs
sudo systemctl restart postgresql

# 3. Firewall
sudo CHAT_IP=<chat_ip> MATCHING_IP=<matching_ip> APP_IP=<app_ip> ./server/firewall.sh
```
Copy `root.crt` (never `ca.key`) to each service server.

#### Running Migrations
```bash
cp .env.example .env && nano .env        # set see_owner password
set -a && source .env && set +a
./scripts/migrate.sh                     # applies pending migrations
./scripts/migrate.sh --baseline          # records existing tables without re-running DDL
```

#### Connection Strings
- **Chat VPS:** `postgresql+asyncpg://see_chat:<pw>@<DB_HOST>:5432/see` (`ssl=verify-full`, `root.crt`)
- **Matching VPS:** `see_matching:<pw>@<DB_HOST>:5432/see` (`sslmode=verify-full`, `sslrootcert=root.crt`)
- **Web App:** `postgres://see_app:<pw>@<DB_HOST>:5432/see?sslmode=verify-full&sslrootcert=/certs/root.crt`

---

## Android APK Build (`.github/workflows/`)

Every push touching `landing/android/**`, `landing/capacitor.config.*`, `landing/mobile-shell/**`, `.github/workflows/android-apk.yml`, or a manual `workflow_dispatch` trigger compiles `SEE-app-debug.apk` on GitHub Actions using Java 21 + Android SDK 36 and publishes it directly to the repository's **GitHub Releases** (`android-latest`).
