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
  applied="$("${PSQL[@]}" -tAc "SELECT 1 FROM schema_migrations WHERE version = '$version'")"
  if [[ "$applied" == "1" ]]; then
    echo "skip   $version"
    continue
  fi
  if [[ "${1:-}" == "--baseline" ]]; then
    "${PSQL[@]}" -c "INSERT INTO schema_migrations (version) VALUES ('$version')"
    echo "record $version (baseline)"
    continue
  fi
  echo "apply  $version"
  "${PSQL[@]}" --single-transaction -f "$file" \
    -c "INSERT INTO schema_migrations (version) VALUES ('$version')"
done
echo "done"
