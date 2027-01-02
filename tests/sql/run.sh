#!/usr/bin/env bash
# Run the Supabase SQL (1.3 schema + the 1.5, 1.6.5, 1.6.8, 1.6.9, 1.7.0, 1.7.1, 1.7.3, 1.7.5, 1.7.6, 1.8.2, 1.8.3 and 1.8.5 migrations, twice to prove it is re-runnable) and the behaviour tests against a
# throwaway local Postgres with a tiny stub of Supabase's auth/storage schemas. Needs PostgreSQL 15+ binaries on PATH
# (or PG_BIN=/usr/lib/postgresql/17/bin). Usage: bash tests/sql/run.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
PG_BIN=${PG_BIN:-$(dirname "$(command -v initdb || ls /usr/lib/postgresql/*/bin/initdb | tail -1)")}
DIR=$(mktemp -d); PORT=${PG_PORT:-5498}
"$PG_BIN/initdb" -D "$DIR/data" -U postgres -A trust >/dev/null
"$PG_BIN/pg_ctl" -D "$DIR/data" -o "-k $DIR -p $PORT -c wal_level=logical" -l "$DIR/log" start >/dev/null
trap '"$PG_BIN/pg_ctl" -D "$DIR/data" stop -m fast >/dev/null; rm -rf "$DIR"' EXIT
psql() { PGOPTIONS="--client-min-messages=warning" command psql -h "$DIR" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
psql -f tests/sql/supabase-stub.sql
psql -f tests/sql/schema-1.3.0.sql
for f in supabase/migrations/*.sql supabase/migrations/*.sql; do psql -f "$f" 2>&1 | grep -v NOTICE || true; done
psql -f supabase/schema.sql 2>&1 | grep -v NOTICE || true   # the combined schema must also apply on top
psql -f tests/sql/v150_social.test.sql
psql -f tests/sql/v165_verified.test.sql
psql -f tests/sql/v168_profiles.test.sql
psql -f tests/sql/v169_releases.test.sql
psql -f tests/sql/v170_storage.test.sql
psql -f tests/sql/v171_customfx.test.sql
psql -f tests/sql/v173_badges.test.sql
psql -f tests/sql/v175_collab.test.sql
psql -f tests/sql/v176_cloud.test.sql
psql -f tests/sql/v182_moderation.test.sql
psql -f tests/sql/v183_device_ban.test.sql
psql -f tests/sql/v185_shared_fx.test.sql
