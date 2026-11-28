#!/bin/bash
# Runs once, when the Docker database is created: roles, the "see" database, and role passwords.
set -euo pipefail
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -f /repo/server/roles.sql
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres \
  -v owner="$SEE_OWNER_PASSWORD" -v app="$SEE_APP_PASSWORD" <<'SQL'
ALTER ROLE see_owner PASSWORD :'owner';
ALTER ROLE see_app PASSWORD :'app';
SQL
