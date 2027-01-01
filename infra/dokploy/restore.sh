#!/bin/bash
# Puts the database of this server back from the backup (docs/STAGING.md, "Putting a backup back").
#   ./restore.sh                            to the last change that reached the store
#   ./restore.sh "2027-02-20 14:05:00+01"   to that moment, Lagos time
#   ./restore.sh --open                     only the second half: shows the figures again, and opens after a yes
# It asks twice: before anything is changed, and, with the restored figures on the screen, before anybody gets in.
set -euo pipefail
target=${1:-}
. "$(dirname "$(readlink -f "$0")")/stack.sh"
before=.restore-before
sql() { stack exec -T postgres psql -U postgres -d dip_ledger -v ON_ERROR_STOP=1 -Atc "$1"; }

figures() {
  sql "SELECT 'businesses', count(*)::text FROM tenants
    UNION ALL SELECT 'people', count(*)::text FROM users
    UNION ALL SELECT 'shifts', count(*)::text FROM shifts
    UNION ALL SELECT 'newest shift', coalesce(max(opened_at)::text, 'none') FROM shifts
    UNION ALL SELECT 'shop sales', count(*)::text FROM mart_sales
    UNION ALL SELECT 'newest shop sale', coalesce(max(sold_at)::text, 'none') FROM mart_sales
    UNION ALL SELECT 'deliveries', count(*)::text FROM deliveries
    UNION ALL SELECT 'payments to Dip Ledger', count(*)::text FROM billing_payments
    UNION ALL SELECT 'newest audit entry', coalesce(max(server_at)::text, 'none') FROM audit_log"
}
show() {
  printf '\n%-26s %-34s %s\n' '' 'put back' 'before the restore'
  figures | while IFS='|' read -r name value; do
    printf '%-26s %-34s %s\n' "$name" "$value" "$(sed -n "s/^$name|//p" $before 2>/dev/null || true)"
  done
  echo
}

if [ "$target" != --open ]; then
  echo "This puts the $environment database back to ${target:-the last change that reached the store}."
  echo "Everything that was recorded after that is gone from the server. The present database is kept beside it."
  read -rp "Type $environment to go on: " answer
  [ "$answer" = "$environment" ] || { echo "Nothing was done."; exit 1; }

  stack stop api worker powersync-compact powersync backup
  # For the comparison below; a database that is broken has none.
  figures >$before 2>/dev/null || echo "The present database gives no figures." >&2
  stack stop postgres
  if ! stack run --rm --no-deps restore restore.sh ${target:+"$target"}; then
    echo "The restore did not succeed; see the message above. The database of before is still there, and everything stays" >&2
    echo "stopped. Try again, or go on with it as it was: docker compose --project-name $project --env-file .env up -d --no-build" >&2
    exit 1
  fi
  stack up -d --no-build --wait --wait-timeout 3600 postgres
  # From here on nobody is charged until Paystack has said what was paid since (apps/api/src/billing/after-restore.ts).
  sql "INSERT INTO platform_settings (key, value)
    SELECT 'paystack_unchecked_since', coalesce(to_char(max(started_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'), 'the beginning')
    FROM billing_payments WHERE method <> 'transfer'
    ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()" >/dev/null
fi

show
echo "Only the database runs: nobody can work yet, and no phone can send. Are these the figures you expect?"
echo "If not, type anything else, and run this again with another moment."
read -rp "Type open to let everybody in: " answer || answer=
if [ "$answer" != open ]; then
  echo "Everything stays closed. To open it later: ./restore.sh --open"; exit 1
fi
# The roles get the passwords of .env again, and newer migrations are applied.
stack run --rm --no-deps migrate
stack run --rm --no-deps api node dist/billing/after-restore-cli.js \
  || echo "Nobody is charged until Paystack has answered: the worker asks again every 15 seconds." >&2
stack up -d --no-build
rm -f $before
echo "Done. Later, when all is well, remove the copy that was kept:"
echo "  docker exec $project-postgres-1 sh -c 'ls -d /var/lib/postgresql/data/before-restore-*'"
