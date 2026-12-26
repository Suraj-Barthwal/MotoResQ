#!/usr/bin/env bash
# A second local project for the public demo: its own database (motoresq_demo) and sign-in at http://127.0.0.1:54331.
# Needs start.sh running. Makes the database anew every time. The normal local database is only read.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); REPO=$(cd "$HERE/../.." && pwd)
D=${MOTORESQ_DEV:-$HOME/.motoresq-dev}; BIN="$D/root/usr/lib/postgresql/18/bin"
export LD_LIBRARY_PATH="$D/root/usr/lib/x86_64-linux-gnu" PGPASSWORD=postgres PGOPTIONS='-c client_min_messages=warning'
AT=(-h 127.0.0.1 -p 54322 -U supabase_admin)
"$BIN/psql" "${AT[@]}" -d postgres -q -v ON_ERROR_STOP=1 -c 'drop database if exists motoresq_demo with (force)' -c 'create database motoresq_demo owner postgres'
# The tables come from the normal database, their contents only where a new project would have them too.
"$BIN/pg_dump" "${AT[@]}" -d postgres --schema-only --no-publications --no-subscriptions | "$BIN/psql" "${AT[@]}" -d motoresq_demo -q -v ON_ERROR_STOP=1 >/dev/null
"$BIN/pg_dump" "${AT[@]}" -d postgres --data-only -t auth.schema_migrations -t public.cities -t public.platform_settings -t public.services -t public.service_items | "$BIN/psql" "${AT[@]}" -d motoresq_demo -q -v ON_ERROR_STOP=1 >/dev/null
"$BIN/psql" -h 127.0.0.1 -p 54322 -U postgres -d motoresq_demo -q -v ON_ERROR_STOP=1 -1 -f "$REPO/supabase/seed.sql" -f "$REPO/supabase/demo.sql"
export GATEWAY_PORT=54331 AUTH_PORT=9998 LOCAL_DATABASE=motoresq_demo
mkdir -p "$D/demo"; python3 "$HERE/gateway.py" --write-env "$D/demo"
set -a; . "$D/demo/auth.env"; set +a
trap 'kill $(jobs -p) 2>/dev/null || true' EXIT
(cd "$D/auth" && exec ./auth serve) > "$D/demo/auth.log" 2>&1 &
python3 "$HERE/gateway.py"
