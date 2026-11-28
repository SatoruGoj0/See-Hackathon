#!/usr/bin/env bash
# Apply pending SQL migrations in order. Each file runs once, in a transaction,
# and is recorded in schema_migrations.
#
# Usage:  DATABASE_URL=postgres://user:pass@host:5432/see ./scripts/migrate.sh
#         ./scripts/migrate.sh --baseline   # DB was already created by hand: only record files
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is not set}"
DIR="$(cd "$(dirname "$0")/../migrations" && pwd)"
PSQL=(psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -X -q)

"${PSQL[@]}" -c "CREATE TABLE IF NOT EXISTS schema_migrations (
    version    TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);"

for file in "$DIR"/*.sql; do
  version="$(basename "$file" .sql)"
  # Only names like 0003_add_posts; anything else is refused, not run.
  if [[ ! "$version" =~ ^[0-9]{4}_[a-z0-9_]+$ ]]; then
    echo "refuse $version: name must look like 0001_some_change.sql" >&2
    exit 1
  fi
  # The version goes to psql as a variable (:'v'), never pasted into the SQL text.
  applied="$(echo "SELECT 1 FROM schema_migrations WHERE version = :'v'" | "${PSQL[@]}" -tA -v v="$version")"
  if [[ "$applied" == "1" ]]; then
    echo "skip   $version"
    continue
  fi
  if [[ "${1:-}" == "--baseline" ]]; then
    echo "INSERT INTO schema_migrations (version) VALUES (:'v')" | "${PSQL[@]}" -v v="$version"
    echo "record $version (baseline)"
    continue
  fi
  echo "apply  $version"
  { cat "$file"; echo; echo "INSERT INTO schema_migrations (version) VALUES (:'v');"; } \
    | "${PSQL[@]}" --single-transaction -v v="$version"
done
echo "done"
