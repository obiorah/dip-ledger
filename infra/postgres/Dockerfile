# Postgres with pgBackRest (NFR-11), for staging and production. The archive command runs inside Postgres, so the
# two have to be in one image. The same image takes the backups, restores and tries a restore out.
FROM docker.io/library/postgres:16-bookworm
RUN apt-get update \
  && apt-get install -y --no-install-recommends pgbackrest curl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && install -d -o postgres -g postgres /var/lib/pgbackrest /var/spool/pgbackrest /var/log/pgbackrest /drill
COPY pgbackrest.conf /etc/pgbackrest/pgbackrest.conf
COPY postgresql.conf /etc/postgresql/postgresql.conf
COPY --chmod=755 backup.sh restore.sh drill.sh disk.sh /usr/local/bin/
