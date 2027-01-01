# MinIO's own client, only to make the bucket and the API's user (infra/dokploy/docker-compose.yml). The last official
# release, from GitHub as the server is, checked against its published checksum.
FROM docker.io/library/alpine:3.20
ARG RELEASE=RELEASE.2025-08-13T08-35-41Z
ARG SHA256=01f866e9c5f9b87c2b09116fa5d7c06695b106242d829a8bb32990c00312e891
RUN wget -q -O /usr/local/bin/mc \
      "https://github.com/minio/mc/releases/download/${RELEASE}/mc.linux-amd64.${RELEASE}" \
  && echo "${SHA256}  /usr/local/bin/mc" | sha256sum -c - \
  && chmod +x /usr/local/bin/mc
COPY --chmod=755 setup.sh /usr/local/bin/setup.sh
USER nobody
ENV HOME=/tmp
CMD ["setup.sh"]
