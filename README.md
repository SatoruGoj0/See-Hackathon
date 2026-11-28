# SEE chat

Group chat service for the SEE platform: chat rooms for matched groups of 2–6 people, served over WebSocket and backed by PostgreSQL. The matching engine is in a separate repository and uses the same database.

```
apps/chat/see_chat/           chat service (FastAPI + WebSocket)
packages/shared/see_shared/   config, DB session, soft-delete helper, AES-GCM crypto
db/schema.sql                 database schema (source of truth for the shared DB)
migrations/                   Alembic; 0001 applies db/schema.sql
deploy/                       systemd unit + nginx WebSocket proxy examples
```

## Requirements
- Python 3.12+
- PostgreSQL 14+ (the `pgcrypto` extension must be available)

## Install
```bash
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -e ".[dev]"
```

## Configure
```bash
cp .env.example .env
# Set DATABASE_URL (asyncpg form: postgresql+asyncpg://user:pass@host:5432/db)
# Set ENCRYPTION_KEY:
python -c "import os,base64;print(base64.urlsafe_b64encode(os.urandom(32)).decode())"
```
The service reads `HOST`, `PORT`, `DATABASE_URL`, `LOG_LEVEL` and `ENCRYPTION_KEY` from the environment or from `./.env`. If a required value is missing, it exits with a clear error. Never commit `.env`.

## Database schema
`db/schema.sql` is the single source of truth for the shared database. The matching repo should refer to this file rather than keep its own copy.

```bash
alembic upgrade head            # empty database: create all tables
alembic stamp 0001              # tables already created from db/schema.sql by hand: just mark as applied
alembic upgrade head --sql      # print the SQL without touching a database
```
To change the schema, add a new Alembic migration (`alembic revision -m "..."`), update `db/schema.sql` to match, and tell the matching team.

## Run
```bash
see-chat                        # or: python -m see_chat
curl localhost:8002/health      # {"service":"chat","status":"ok"}
curl localhost:8002/health/db   # checks the DB connection
```
WebSocket stub (echo only for now): `ws://localhost:8002/ws/rooms/<room_id>`.

## Data conventions
- **Soft delete only.** Every table has `is_deleted`. To delete, set `is_deleted = true`. Foreign keys are `ON DELETE RESTRICT`, so a hard delete fails. Filter reads with `see_shared.db.not_deleted(...)`.
- **Encrypted payloads.** `messages.body_encrypted` and `users.bio_encrypted` are `BYTEA`, encrypted with AES-256-GCM (`see_shared.crypto`). Messages store the IV and tag in `encryption_iv` / `encryption_tag`.

## Deploying on a Linux VPS
```bash
sudo useradd --system --home /opt/see see
sudo git clone <repo> /opt/see && cd /opt/see
sudo python3.12 -m venv .venv && sudo .venv/bin/pip install .
sudo cp .env.example .env && sudo nano .env      # DATABASE_URL, ENCRYPTION_KEY
sudo chown -R see:see /opt/see && sudo chmod 600 /opt/see/.env
sudo -u see .venv/bin/alembic upgrade head       # or `alembic stamp 0001` if tables already exist

sudo cp deploy/see-chat.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now see-chat
sudo cp deploy/nginx-chat.conf /etc/nginx/sites-available/see-chat   # edit server_name
sudo ln -s /etc/nginx/sites-available/see-chat /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d chat.example.com
journalctl -u see-chat -f
```
