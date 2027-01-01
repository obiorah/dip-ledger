#!/bin/bash
# The restore drill (NFR-11, monthly in Phase 1): restores the newest backup beside the running database, starts it
# without a network, checks it and throws it away. Nothing of the real database is touched.
set -euo pipefail
DATA=/drill/pgdata
SOCKET=/tmp/drill
started=$(date +%s)
rm -rf "$DATA" && mkdir -p -m 700 "$DATA" "$SOCKET"
trap 'pg_ctl -D "$DATA" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$DATA"' EXIT

# archive-mode=off: the copy must never send its own changes to the store.
pgbackrest --stanza=dip-ledger --pg1-path="$DATA" --archive-mode=off restore
pg_ctl -D "$DATA" -w -t 3600 -l /tmp/drill.log \
  -o "-c listen_addresses='' -c unix_socket_directories=$SOCKET -c config_file=/etc/postgresql/postgresql.conf -c archive_mode=off -c shared_buffers=128MB" start \
  || { tail -30 /tmp/drill.log; exit 1; }
q() { psql -h "$SOCKET" -U postgres -d "$1" -Atc "$2"; }
until [ "$(q postgres 'SELECT pg_is_in_recovery()')" = f ]; do sleep 1; done

DB=${POSTGRES_DB:-dip_ledger}
live() { PGCONNECT_TIMEOUT=5 psql -h /var/run/postgresql -U postgres -d "$DB" -Atc "$1" 2>/dev/null || echo '(not running)'; }
last="SELECT coalesce(max(server_at)::text, 'none') FROM audit_log"
echo
echo "RESTORE DRILL $(date -u '+%Y-%m-%d %H:%M UTC')"
printf '%-28s %-34s %s\n' '' restored running
for check in \
  "migrations|SELECT count(*) FROM drizzle.__drizzle_migrations" \
  "businesses|SELECT count(*) FROM tenants" \
  "people|SELECT count(*) FROM users" \
  "audit entries|SELECT count(*) FROM audit_log" \
  "newest audit entry|$last"; do
  printf '%-28s %-34s %s\n' "${check%%|*}" "$(q "$DB" "${check#*|}")" "$(live "${check#*|}")"
done
[ "$(q "$DB" 'SELECT count(*) FROM drizzle.__drizzle_migrations')" -gt 0 ]
# Reads every table once: a damaged page would stop it here.
pg_dump -h "$SOCKET" -U postgres "$DB" >/dev/null
echo "every table could be read"
echo "time taken: $(($(date +%s) - started)) seconds (allowed: 4 hours)"
echo "DRILL PASSED"
