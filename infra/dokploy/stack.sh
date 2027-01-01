# Read by restore.sh and drill.sh: finds the running stack whose Compose file is in this folder.
cd "$(dirname "$(readlink -f "$0")")"
[ -f .env ] || { echo "There is no .env here. Run this on the server, in the folder Dokploy deploys from (docs/STAGING.md)." >&2; exit 1; }
environment=$(sed -n 's/^APP_ENVIRONMENT=//p' .env | tail -1)
project=$(docker ps -a --filter "label=com.docker.compose.service=postgres" --filter "label=com.docker.compose.project.working_dir=$PWD" \
  --format '{{.Label "com.docker.compose.project"}}' | sort -u)
[ "$(printf '%s\n' "$project" | grep -c .)" = 1 ] || { echo "Cannot tell which stack is $environment: found '${project:-none}'." >&2; exit 1; }
# Without the keyboard: `docker compose run` would swallow an answer that is meant for the script.
stack() { docker compose --project-name "$project" --env-file .env --file docker-compose.yml "$@" </dev/null; }
