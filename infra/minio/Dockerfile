# MinIO is archived upstream: its public images and dl.min.io downloads are gone. This wraps the last
# official release binary, still on GitHub, and checks it against the published checksum.
# Local development only. It gets no security fixes, so choose a replacement before staging.
FROM docker.io/library/alpine:3.20
ARG RELEASE=RELEASE.2025-09-07T16-13-09Z
ARG SHA256=7c5bd8512c6e966455b1d198209358b2d191c77a83ab377c4073281065fb855f
RUN wget -q -O /usr/local/bin/minio \
      "https://github.com/minio/minio/releases/download/${RELEASE}/minio.linux-amd64.${RELEASE}" \
  && echo "${SHA256}  /usr/local/bin/minio" | sha256sum -c - \
  && chmod +x /usr/local/bin/minio
ENTRYPOINT ["minio"]
