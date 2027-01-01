#!/bin/bash
# Puts the database back from the backup. infra/dokploy/restore.sh stops the other containers and starts this one.
#   restore.sh                          to the last change that was sent
#   restore.sh "2027-02-20 14:05:00+01" to that moment
set -euo pipefail
DATA=/var/lib/postgresql/data/pgdata
if [ -e "$DATA/postmaster.pid" ] && pg_isready -q -h /var/run/postgresql; then
  echo "restore: Postgres is running. Stop it first." >&2; exit 1
fi
pgbackrest --stanza=dip-ledger info
if [ -d "$DATA" ] && [ -n "$(ls -A "$DATA")" ]; then
  old="/var/lib/postgresql/data/before-restore-$(date -u +%Y%m%dT%H%M%SZ)"
  mv "$DATA" "$old"
  echo "restore: the present database is kept in $old"
fi
mkdir -p -m 700 "$DATA"
args=(--stanza=dip-ledger --archive-mode=preserve)
[ -z "${1:-}" ] || args+=(--type=time "--target=$1" --target-action=promote)
pgbackrest "${args[@]}" restore
echo "restore: done. Postgres replays the last changes when it starts."
