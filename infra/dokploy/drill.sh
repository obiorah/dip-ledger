#!/bin/bash
# The monthly restore drill (NFR-11): restores the newest backup beside the running database and checks it.
# Nothing stops and nothing is changed. It needs as much free disk as the database has.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/stack.sh"
stack run --rm --no-deps drill
