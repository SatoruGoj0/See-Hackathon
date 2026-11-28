#!/usr/bin/env bash
# UFW rules for the DB server: SSH + Postgres only from the app servers.
# Usage: sudo CHAT_IP=1.2.3.4 MATCHING_IP=5.6.7.8 APP_IP=9.10.11.12 ./server/firewall.sh
set -euo pipefail
: "${CHAT_IP:?}" "${MATCHING_IP:?}" "${APP_IP:?}"
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
for ip in "$CHAT_IP" "$MATCHING_IP" "$APP_IP"; do
  ufw allow from "$ip" to any port 5432 proto tcp
done
ufw --force enable
ufw status verbose
