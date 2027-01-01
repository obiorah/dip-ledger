#!/bin/bash
# Puts the database of this server back from the backup (docs/STAGING.md, "Putting a backup back").
#   ./restore.sh                            to the last change that reached the store
#   ./restore.sh "2027-02-20 14:05:00+01"   to that moment, Lagos time
set -euo pipefail
target=${1:-}
. "$(dirname "$(readlink -f "$0")")/stack.sh"
echo "This puts the $environment database back to ${target:-the last change that reached the store}."
echo "Everything that was recorded after that is gone from the server. The present database is kept beside it."
read -rp "Type $environment to go on: " answer
[ "$answer" = "$environment" ] || { echo "Nothing was done."; exit 1; }

stack stop api worker powersync backup postgres
if ! stack run --rm --no-deps restore restore.sh ${target:+"$target"}; then
  echo "The restore did not succeed. The API stays stopped; see the message above and docs/STAGING.md." >&2; exit 1
fi
# The roles get the passwords of .env again and newer migrations are applied, then everything else starts.
stack up -d --no-build --wait --wait-timeout 3600 postgres
stack up -d --no-build
echo "Done. Check the figures now, before anybody works on. Later, when all is well, remove the copy that was kept:"
echo "  docker exec $project-postgres-1 sh -c 'ls -d /var/lib/postgresql/data/before-restore-*'"
