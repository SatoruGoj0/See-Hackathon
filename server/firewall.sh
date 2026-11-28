#!/usr/bin/env bash
# UFW rules for the DB server: SSH + Postgres only from the two app servers.
# Usage: sudo CHAT_IP=1.2.3.4 MATCHING_IP=5.6.7.8 ./server/firewall.sh
set -euo pipefail
: "${CHAT_IP:?}" "${MATCHING_IP:?}"
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow from "$CHAT_IP"     to any port 5432 proto tcp
ufw allow from "$MATCHING_IP" to any port 5432 proto tcp
ufw --force enable
ufw status verbose
