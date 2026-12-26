#!/usr/bin/env bash
# Installs real Postgres 18 + PostGIS and Supabase Auth, Realtime and Storage under ~/.motoresq-dev. No root and no Docker needed.
# Run inside Ubuntu (WSL): bash tools/local-stack/setup.sh
set -euo pipefail
D=${MOTORESQ_DEV:-$HOME/.motoresq-dev}
AUTH_VERSION=v2.200.0
mkdir -p "$D"/{debs,root,auth,apt/lists/partial,apt/cache/archives/partial}

fetch_postgres() {
  [ -f "$D/root/usr/share/postgresql/18/extension/postgis.control" ] && return
  # A private package index: the system one may be stale, and refreshing that needs root.
  # Any Postgres already installed (GitHub's machines have one) is left out of the package status, or it would not be downloaded.
  # What the other programs need goes too: some need that Postgres, and nothing here is really installed.
  awk 'BEGIN { RS = ""; ORS = "\n\n" } !/^Package: (postgresql|libpq)/' /var/lib/dpkg/status | sed -E '/^(Pre-Depends|Depends|Breaks|Conflicts):/d' > "$D/apt/status"
  local opt=(-o Dir::State::status="$D/apt/status" -o Dir::State::lists="$D/apt/lists" -o Dir::Cache="$D/apt/cache" -o APT::Sandbox::User="" -o Debug::NoLocking=1)
  apt-get "${opt[@]}" update -qq
  cd "$D/debs"
  apt-get "${opt[@]}" install -s --no-install-recommends postgresql-18 postgresql-18-postgis-3 postgresql-18-postgis-3-scripts | awk '/^Inst/{print $2}' \
    | xargs -P 6 -n 8 apt-get "${opt[@]}" download -qq
  for f in *.deb; do dpkg -x "$f" "$D/root"; done
  # Normally created by the package's install step.
  ln -sf postgis-3.control "$D/root/usr/share/postgresql/18/extension/postgis.control"
}
fetch_auth() {
  [ -x "$D/auth/auth" ] && return
  curl -fsSL "https://github.com/supabase/auth/releases/download/$AUTH_VERSION/auth-$AUTH_VERSION-x86.tar.gz" | tar xz -C "$D/auth"
}
fetch_postgres & a=$!
fetch_auth & b=$!
# The versions of Supabase's own docker-compose.yml.
HERE=$(cd "$(dirname "$0")" && pwd); mkdir -p "$D/images"
python3 "$HERE/image.py" supabase/realtime:v2.190.20 "$D/images/realtime" & c=$!
python3 "$HERE/image.py" supabase/storage-api:v1.112.8 "$D/images/storage" & d=$!
wait $a; wait $b; wait $c; wait $d
command -v bwrap >/dev/null || { echo "bubblewrap is missing: sudo apt install bubblewrap"; exit 1; }
LD_LIBRARY_PATH="$D/root/usr/lib/x86_64-linux-gnu" "$D/root/usr/lib/postgresql/18/bin/postgres" --version
echo "Ready. Start it with: bash tools/local-stack/start.sh"
