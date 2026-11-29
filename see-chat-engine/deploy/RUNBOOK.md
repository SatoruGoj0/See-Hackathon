# SEE chat — runbook (Chat VPS, Ubuntu/Debian)

## Prerequisites
- The DB server allows this VPS's IP on 5432, and role `see_chat` exists with the grants from See-Hackathon migrations (0003 + 0006). Migration 0002 (`messages.thread_root_id`) must be applied.
- A DNS name (below: `chat.example.com`) pointing at the VPS.
- The main backend's and Matching's IPs, for the `/internal/` allow-list.

## Install
```bash
sudo apt install -y python3.12-venv nginx certbot python3-certbot-nginx
sudo useradd --system --home /opt/see-chat --shell /usr/sbin/nologin see
sudo git clone <this repo> /opt/see-chat && cd /opt/see-chat
sudo python3.12 -m venv .venv && sudo .venv/bin/pip install .
sudo cp .env.example .env && sudo nano .env
sudo chown -R see:see /opt/see-chat && sudo chmod 600 .env
```
Required in `.env` for `ENV=prod`: `DATABASE_URL` (role `see_chat`, `?ssl=require`), `ENCRYPTION_KEY`, `ALLOWED_ORIGINS`, `INTERNAL_API_SECRET`, `JWT_ISSUER`, `JWT_AUDIENCE`, `JWT_PUBLIC_KEY` or `JWT_JWKS_URL`. Optional AI: `AI_ENABLED=true` + `GEMINI_API_KEY`. The service refuses to start, with a readable message, if something required is missing.

Generate secrets:
```bash
python3 -c "import os,base64;print(base64.b64encode(os.urandom(32)).decode())"   # ENCRYPTION_KEY
python3 -c "import secrets;print(secrets.token_hex(32))"                         # INTERNAL_API_SECRET
```
`ENCRYPTION_KEY` can't be changed later without re-encrypting every message (key rotation is not built yet). Back it up somewhere safe.

## Service
```bash
sudo cp deploy/see-chat.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now see-chat
systemctl status see-chat
curl -s localhost:8002/health && curl -s localhost:8002/health/db
```
Run **one** instance: connections and the AI queue are in memory.

## TLS + nginx
```bash
sudo certbot certonly --nginx -d chat.example.com
sudo cp deploy/nginx-chat.conf /etc/nginx/sites-available/see-chat
sudo nano /etc/nginx/sites-available/see-chat    # server_name, cert paths, BACKEND_IP, MATCHING_IP
sudo ln -s /etc/nginx/sites-available/see-chat /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo ufw allow 'Nginx Full' && sudo ufw allow OpenSSH && sudo ufw enable
curl https://chat.example.com/health
```
Certbot renews automatically (`systemctl list-timers | grep certbot`).

## Update
```bash
cd /opt/see-chat && sudo -u see git pull && sudo .venv/bin/pip install . && sudo systemctl restart see-chat
```
Open sockets are dropped on restart; clients reconnect and reload history over REST.

## Health and logs
| What | Where |
|---|---|
| Liveness | `GET /health` (no DB) |
| DB reachability | `GET /health/db` → 200 / 503 (use for uptime monitoring) |
| App log | `journalctl -u see-chat -f` |
| Access log | `/var/log/nginx/see-chat.access.log` (path only, no query string → no tokens) |

The app never logs message text, and redacts `token=` and `Bearer` values. AI failures appear as `AI <kind> skipped for room <id>: <ExceptionType>`.

## Troubleshooting
- **WS closes 4401:** token invalid/expired, or JWT settings (`JWT_ISSUER`, `JWT_AUDIENCE`, key) don't match the backend.
- **WS closes 4403 / REST 403:** user is not an accepted, active member of an active room.
- **WS closes 1008:** the browser's `Origin` is not in `ALLOWED_ORIGINS`.
- **WS closes 1011 or `/health/db` 503:** DB unreachable — check the DB allow-list and `DATABASE_URL`.
- **`permission denied` in the log:** a grant for `see_chat` is missing; fix it with a migration in See-Hackathon.
- **`/internal/rooms` 403 from nginx:** caller IP not in `allow`; **401:** HMAC secret or clock skew (> 5 min).
- **No AI messages:** `AI_ENABLED`, `GEMINI_API_KEY`, `chat_rooms.ai_enabled`, quiet hours (00:00–08:00 Tbilisi), or the 1/min and 20/day limits.

## Load test (target ≈ 200 concurrent sockets)
Use a test room and test users only.
```bash
pip install websockets
python scripts/loadtest.py --url wss://chat.example.com --room <room_id> \
    --tokens tokens.txt --sockets 200 --messages 3
```
`tokens.txt`: one JWT per line for that room's members. Watch `journalctl -u see-chat` and `top` during the run. Expect `connected=200`, `failed=0` and a p95 ACK latency well under a second.
