# SEE database

The shared PostgreSQL database for the SEE platform: its schema, migrations and DB server setup.
The SEE web app lives in `landing/`; the chat and matching services are in their own repos.

```
[ SEE web app (landing/) ]   [ Matching Engine VPS ] ◄──► [ Chat VPS ]
            │                         │                       │
            └─────────────► [ DB Server ] ◄───────────────────┘
                            (this repo)   port 5432 open only to these servers, SSL verified
```

```
migrations/0001_initial_schema.sql            tables and indexes
migrations/0002_message_threads.sql           thread replies in chat
migrations/0003_app_accounts_and_security.sql sign-in (email+password or Google), age 16+, app tables, per-role rights
scripts/migrate.sh                            applies pending migrations; records them in schema_migrations
server/roles.sql                              database and roles (see_owner, see_chat, see_matching, see_app)
server/pg_hba.conf.example                    allow only the app servers, over SSL
server/firewall.sh                            UFW: SSH, plus 5432 only from the app servers
```

Append new `NNNN_name.sql` files, never edit applied ones. `migrate.sh` refuses other file names.

## Conventions
- **Soft delete only.** Every table has `is_deleted`. No role has `DELETE`; foreign keys are `ON DELETE RESTRICT`.
- **Minimum age 16.** A trigger on `users.birth_date` rejects anyone younger; `match_requests.preferred_min_age` is at least 16.
- **One account per email, any letter case.** Unique index on `lower(email)`. Query with `lower(email) = $1`.
- **Sign-in.** `password_hash` (scrypt, set by the web app) and/or `google_sub`. Sample members (`is_demo`) have neither.
- **Encrypted payloads** are AES-256-GCM with a 32-byte key shared by the services:
  - `messages`: `body_encrypted` + `encryption_iv` (12 bytes) + `encryption_tag` (16 bytes) + `encryption_key_id`.
  - `users.bio_encrypted`: one value, `IV (12) || ciphertext || tag (16)`, key in `bio_key_id`.
  - Associated data (AAD) is required, so a ciphertext can't be moved to another row:
    `see:message:<room_id>:<message id>` for messages, `see:bio:<user id>` for bios.
  - Key rotation: add a key with a new id, encrypt new rows with it, keep old keys to read old rows.
- **Schema changes** go only through a new file in `migrations/`. Tell the chat, matching and app teams first.

## Who can do what
Granted in `0003`. A service that needs more asks for a new migration instead of using another role.

| Role | Reads | Writes |
| --- | --- | --- |
| `see_chat` | users (id, name, avatar, flags only), groups, members, rooms, messages, reactions, receipts | messages, reactions, receipts, AI state, own read position |
| `see_matching` | users (profile fields, no email/password/bio), languages, interests, match requests and groups | match requests, groups, members, rooms |
| `see_app` | everything the web app shows | users, sessions, interests, Spaces, messages, posts, likes, comments, games |

Column-level grants mean `SELECT *` on `users` fails for chat and matching: list the columns you need.

## DB server setup (Ubuntu, once)
```bash
sudo apt install -y postgresql
git clone <this repo> ~/see-db && cd ~/see-db

# 1. Database and roles, then a password for each role
sudo -u postgres psql -f server/roles.sql
sudo -u postgres psql -c '\password see_owner'   # repeat for see_chat, see_matching, see_app

# 2. SSL with a certificate the app servers can verify (see below), then in
#    /etc/postgresql/<ver>/main/postgresql.conf:  listen_addresses = '*'   ssl = on
#    append server/pg_hba.conf.example to pg_hba.conf, with the real IPs filled in
sudo systemctl restart postgresql

# 3. Firewall
sudo CHAT_IP=<chat vps ip> MATCHING_IP=<matching vps ip> APP_IP=<web app ip> ./server/firewall.sh
```

### SSL certificate the clients can check
`sslmode=require` only encrypts; it doesn't prove the client reached the real server.
Use your own small CA and `verify-full` on every client:

```bash
# on the DB server, once
openssl req -new -x509 -days 3650 -nodes -subj "/CN=SEE DB CA" -keyout ca.key -out root.crt
openssl req -new -nodes -subj "/CN=db.getseeapp.com" -keyout server.key -out server.csr
printf "subjectAltName=DNS:db.getseeapp.com,IP:<DB_IP>\n" > san.ext
openssl x509 -req -in server.csr -CA root.crt -CAkey ca.key -CAcreateserial -days 825 -extfile san.ext -out server.crt
sudo install -o postgres -m 600 server.key /etc/postgresql/<ver>/main/server.key
sudo install -o postgres -m 644 server.crt /etc/postgresql/<ver>/main/server.crt
# postgresql.conf: ssl_cert_file / ssl_key_file pointing to these files
```

Copy `root.crt` (not `ca.key`) to each app server. Keep `ca.key` offline.

## Running migrations (on the DB server)
```bash
cp .env.example .env && nano .env        # see_owner password
set -a && source .env && set +a
./scripts/migrate.sh                     # applies pending migrations
./scripts/migrate.sh --baseline          # tables already created by hand: only records them as applied
```
`0003` needs the `see_app` role: run `server/roles.sql` again first on an existing server (it skips what exists).

## Connection strings for the app servers
- Chat VPS: `postgresql+asyncpg://see_chat:<pw>@<DB_HOST>:5432/see` with SSL `verify-full` and `root.crt`
- Matching VPS: `see_matching:<pw>@<DB_HOST>:5432/see` with `sslmode=verify-full`, `sslrootcert=root.crt`
- Web app: `postgres://see_app:<pw>@<DB_HOST>:5432/see?sslmode=verify-full&sslrootcert=/certs/root.crt`
