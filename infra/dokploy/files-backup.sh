#!/bin/sh
# The `backup-files` container (NFR-12): copies new and changed files to the store at once and then every 24 hours.
# Copies and never deletes: a file removed here by mistake, or by somebody who broke in, is still there.
while :; do
  if rclone copy "$FROM" "$TO" --checksum --transfers 4 --stats-one-line --stats-log-level NOTICE --stats 1h; then
    touch /tmp/last-copy-ok
    echo "files: copied, $(date -u)"
    [ -z "${FILES_BACKUP_PING_URL:-}" ] || wget -q -O /dev/null "$FILES_BACKUP_PING_URL" || echo "files: the ping did not arrive"
    sleep 86400 & wait $!
  else
    echo "files: FAILED, again in 10 minutes"
    sleep 600 & wait $!
  fi
done
