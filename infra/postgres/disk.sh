#!/bin/bash
# The `disk` container (NFR-13): tells Uptime Kuma every 5 minutes how full the server's disk is, and raises the alarm at
# 80%. It matters most when the backup store is away: the changes then wait on this disk, without a limit.
set -uo pipefail
DATA=/var/lib/postgresql/data
WARN=${DISK_WARN_PERCENT:-80}

look() {
  local used waiting status
  used=$(df --output=pcent "$DATA" | tr -dc 0-9)
  waiting=$(du -sm "$DATA/pgdata/pg_wal" 2>/dev/null | cut -f1)
  status=up
  [ "$used" -lt "$WARN" ] || status=down
  echo "disk: $used% used, $status; ${waiting:-?} MB of changes on it"
  touch /tmp/last-look
  [ -n "${DISK_PING_URL:-}" ] || return 0
  curl -fsS -m 20 --retry 3 -o /dev/null -G "$DISK_PING_URL" \
    --data-urlencode "status=$status" --data-urlencode "ping=$used" \
    --data-urlencode "msg=The disk is $used% full. Changes on it for the backup: ${waiting:-?} MB" \
    || echo "disk: the ping did not arrive"
}

while :; do
  look
  [ "${1:-}" != once ] || exit 0
  sleep 300 &
  wait $!
done
