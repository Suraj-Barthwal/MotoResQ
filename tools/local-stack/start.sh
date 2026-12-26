#!/usr/bin/env bash
# Starts Postgres (54322), Supabase Auth, Realtime and Storage, and a gateway (54321) that behaves like a local Supabase project.
# Emails sent by Auth are readable at http://127.0.0.1:54321/mail. Usage: start.sh [--reset]
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); REPO=$(cd "$HERE/../.." && pwd)
D=${MOTORESQ_DEV:-$HOME/.motoresq-dev}
BIN="$D/root/usr/lib/postgresql/18/bin"
export LD_LIBRARY_PATH="$D/root/usr/lib/x86_64-linux-gnu"
[ -x "$BIN/postgres" ] && [ -x "$D/auth/auth" ] && [ -e "$D/images/realtime.image" ] && [ -e "$D/images/storage.image" ] || { echo "Run tools/local-stack/setup.sh first"; exit 1; }
if [ "${1:-}" = "--reset" ]; then
  "$BIN/pg_ctl" -D "$D/data" stop -m fast >/dev/null 2>&1 || true
  rm -rf "$D/data" "$D/files"
fi
if [ ! -d "$D/data" ]; then
  echo postgres > "$D/pw"
  "$BIN/initdb" -D "$D/data" -U postgres --pwfile="$D/pw" --auth-host=scram-sha-256 --auth-local=trust -E UTF8 --locale=C.UTF-8 >/dev/null
fi
PG=(-h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -q)
export PGPASSWORD=postgres PGOPTIONS='-c client_min_messages=warning'
"$BIN/pg_ctl" -D "$D/data" status >/dev/null 2>&1 || \
  "$BIN/pg_ctl" -D "$D/data" -l "$D/postgres.log" -w -o "-p 54322 -c listen_addresses=127.0.0.1 -c wal_level=logical -c unix_socket_directories=$D" start >/dev/null
trap 'kill $(jobs -p) 2>/dev/null || true; "$BIN/pg_ctl" -D "$D/data" stop -m fast >/dev/null' EXIT
"$BIN/psql" "${PG[@]}" -f "$HERE/shim.sql"

python3 "$HERE/gateway.py" --write-env "$D"
set -a; . "$D/auth.env"; set +a
(cd "$D/auth" && ./auth migrate) > "$D/auth.log" 2>&1 || { tail -5 "$D/auth.log"; exit 1; }

# Runs a program from an unpacked image: its own files, this machine's network, no other access.
inside() { # inside <image> <folder for files> <env file> <command...>
  local root="$D/images/$1" files="$2" vars="$3"; shift 3
  env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/tmp bash -c 'set -a; . "$1"; shift; exec "$@"' _ "$vars" \
    bwrap --bind "$root" / --proc /proc --dev /dev --tmpfs /tmp --bind "$files" /var/lib/storage --chdir /app --die-with-parent "$@"
}
mkdir -p "$D/files" "$D/images/realtime/var/lib/storage" "$D/images/storage/var/lib/storage"
inside realtime "$D/files" "$D/realtime.env" /app/run.sh /app/bin/server > "$D/realtime.log" 2>&1 &
inside storage "$D/files" "$D/storage.env" node dist/start/server.js > "$D/storage.log" 2>&1 &
sql() { "$BIN/psql" "${PG[@]}" -tAc "$1"; }
for i in $(seq 60); do
  # Realtime prepares the project's tables when it is first asked about the project.
  curl -s -m 5 -o /dev/null -H "Authorization: Bearer $(cat "$D/anon.jwt")" http://127.0.0.1:54326/api/tenants/realtime-dev/health || true
  [ "$(sql "select to_regprocedure('realtime.topic()') is not null and exists (select 1 from pg_inherits where inhparent = to_regclass('realtime.messages')) and to_regprocedure('storage.foldername(text)') is not null and to_regclass('storage.objects') is not null")" = t ] && break
  [ "$i" = 60 ] && { echo "Realtime or Storage did not start:"; tail -n 15 "$D/realtime.log"; tail -n 15 "$D/storage.log"; exit 1; }
  sleep 1
done

"$BIN/psql" "${PG[@]}" -c 'create schema if not exists local_dev; create table if not exists local_dev.applied (name text primary key)'
for f in "$REPO"/supabase/migrations/*.sql "$REPO"/supabase/seed.sql; do
  [ -f "$f" ] || continue
  n=$(basename "$f")
  if [ -z "$("$BIN/psql" "${PG[@]}" -tAc "select 1 from local_dev.applied where name = '$n'")" ]; then
    "$BIN/psql" "${PG[@]}" -1 -f "$f" -c "insert into local_dev.applied values ('$n')"
    echo "applied $n"
  fi
done
(cd "$D/auth" && exec ./auth serve) >> "$D/auth.log" 2>&1 &
exec 3>&1
python3 "$HERE/gateway.py"
