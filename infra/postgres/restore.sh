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
# Before anything is moved: without a backup there is nothing to put back.
if ! pgbackrest --stanza=dip-ledger --output=json info | grep -q '"type":"full"'; then
  echo "restore: there is no backup in the store. Nothing was changed." >&2; exit 1
fi
old=
if [ -d "$DATA" ] && [ -n "$(ls -A "$DATA")" ]; then
  old="/var/lib/postgresql/data/before-restore-$(date -u +%Y%m%dT%H%M%SZ)"
  mv "$DATA" "$old"
  echo "restore: the present database is kept in $old"
fi
mkdir -p -m 700 "$DATA"
args=(--stanza=dip-ledger --archive-mode=preserve)
[ -z "${1:-}" ] || args+=(--type=time "--target=$1" --target-action=promote)
if ! pgbackrest "${args[@]}" restore; then
  if [ -n "$old" ]; then
    mv "$DATA" "$DATA-failed-$(date -u +%Y%m%dT%H%M%SZ)" && mv "$old" "$DATA"
    echo "restore: it failed, and the database of before is in its place again." >&2
  fi
  exit 1
fi
echo "restore: done. Postgres replays the last changes when it starts."
