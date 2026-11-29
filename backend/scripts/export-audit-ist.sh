#!/usr/bin/env sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

# Prefer the in-container database hostname when invoked from another Compose
# service, otherwise use the published localhost port.
DB_URL=${DATABASE_URL:-postgres://apf:apf@localhost:5442/apartment_finance}

if ! command -v psql >/dev/null 2>&1; then
  echo "psql is not installed; run from the db container instead:" >&2
  echo "docker compose exec -T db psql -U apf -d apartment_finance -f /tmp/audit-times-ist.sql" >&2
  exit 1
fi

psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$SCRIPT_DIR/audit-times-ist.sql"
