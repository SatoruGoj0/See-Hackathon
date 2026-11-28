# SEE database

The shared PostgreSQL database for the SEE platform. This repo contains only the database: its schema, migrations and DB server setup. The app code is in other repos.

```
[ App (Vercel / Lovable) ]
        │ HTTPS              │ HTTPS + WSS
        ▼                    ▼
[ Matching Engine VPS ] ◄──► [ Chat VPS ]
        │                    │
        └──► [ DB Server ] ◄─┘   port 5432 open only to those two IPs
             (this repo)
```

```
migrations/0001_initial_schema.sql   tables and indexes (append new NNNN_*.sql files, never edit applied ones)
scripts/migrate.sh                   applies pending migrations; records them in schema_migrations
server/roles.sql                     database, roles (see_owner, see_chat, see_matching), grants
server/pg_hba.conf.example           allow only the chat and matching VPS IPs, over SSL
server/firewall.sh                   UFW: SSH, plus 5432 only from the two app servers
```

## Conventions
- **Soft delete only.** Every table has `is_deleted`. The app roles have no `DELETE` permission, and foreign keys are `ON DELETE RESTRICT`.
- **Encrypted payloads.** `messages.body_encrypted` and `users.bio_encrypted` are `BYTEA`. The apps encrypt them with AES-256-GCM. Messages store the IV and tag in `encryption_iv` / `encryption_tag`.
- **Schema changes** go only through a new file in `migrations/`. Tell the chat and matching teams before you apply it.

## DB server setup (Ubuntu, once)
```bash
sudo apt install -y postgresql
git clone <this repo> ~/see-db && cd ~/see-db

# 1. Database and roles: edit the CHANGE_ME passwords first
sudo -u postgres psql -f server/roles.sql

# 2. Listen on the network and require SSL
#    /etc/postgresql/<ver>/main/postgresql.conf:  listen_addresses = '*'   ssl = on
#    append server/pg_hba.conf.example to pg_hba.conf, with the real IPs filled in
sudo systemctl restart postgresql

# 3. Firewall
sudo CHAT_IP=<chat vps ip> MATCHING_IP=<matching vps ip> ./server/firewall.sh
```

## Running migrations (on the DB server)
```bash
cp .env.example .env && nano .env        # see_owner password
set -a && source .env && set +a
./scripts/migrate.sh                     # applies pending migrations
./scripts/migrate.sh --baseline          # tables already created by hand: only records them as applied
```

## Connection strings for the app servers
- Chat VPS: `postgresql+asyncpg://see_chat:<pw>@<DB_IP>:5432/see?ssl=require`
- Matching VPS: `see_matching:<pw>@<DB_IP>:5432/see` (with SSL required)
