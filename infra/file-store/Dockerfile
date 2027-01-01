# SeaweedFS, the file store (ADR 0035): the S3 server for local work, CI, staging and production.
# Raise the version here only. Never below 4.42: CVE-2026-73080 and CVE-2026-129851.
FROM docker.io/chrislusf/seaweedfs:4.60@sha256:0a796e4ce986c7ebe3993de8b356ef5c702fe113f18ce999b82f872170e98bae AS seaweedfs
FROM docker.io/library/node:24.24.0-bookworm-slim
COPY --from=seaweedfs /usr/bin/weed /usr/local/bin/weed
COPY start.mjs /start.mjs
RUN install -d -o node -g node /data
USER node
WORKDIR /data
VOLUME /data
CMD ["node", "/start.mjs"]
