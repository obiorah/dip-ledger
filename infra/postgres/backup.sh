#!/bin/bash
# The `backup` container (NFR-11): one backup each night at 01:00 UTC (02:00 in Lagos), full on Sunday and
# differential on the other days, and a full one at once where there is none yet.
set -uo pipefail
STANZA=dip-ledger
DONE=/tmp/last-backup-ok

ping() { [ -z "${BACKUP_PING_URL:-}" ] || curl -fsS -m 20 --retry 3 -o /dev/null "$BACKUP_PING_URL" || echo "backup: the ping did not arrive"; }

backup() {
  echo "backup: $1"
  if pgbackrest --stanza=$STANZA --type="$1" backup; then touch "$DONE"; ping; return 0; fi
  echo "backup: FAILED"; return 1
}

# Takes effect once; afterwards it only checks that the store and the database belong together.
until pgbackrest --stanza=$STANZA stanza-create; do echo "backup: the store or Postgres is not ready"; sleep 15; done

case "${1:-}" in full | diff) backup "$1"; exit ;; esac

pgbackrest --stanza=$STANZA --output=json info | grep -q '"type":"full"' && touch "$DONE"
until [ -e "$DONE" ]; do backup full || sleep 300; done

while :; do
  # Sleep in short steps, so that `docker stop` and a changed clock are noticed.
  now=$(date -u +%s); next=$(date -u -d '01:00' +%s); [ "$next" -gt "$now" ] || next=$((next + 86400))
  while [ "$(date -u +%s)" -lt "$next" ]; do sleep 30; done
  type=diff; [ "$(date -u +%u)" = 7 ] && type=full
  for try in 1 2 3; do backup "$type" && break; sleep 600; done
done
