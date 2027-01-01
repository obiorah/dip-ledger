# ADR 0035: SeaweedFS in place of MinIO

Date: 1 Jan 2027. Status: **accepted** (Obiorah, 1 Jan 2027). Serves NFR-12. SeaweedFS is the file store for local work, CI,
staging and production, in one image: `infra/file-store`.

## Why

MinIO is archived and gets no security fixes. SeaweedFS is under the Apache licence 2.0 and released often (4.60 is the newest).
RustFS is closer to MinIO, but its stable versions are new and it had several serious sign-in faults while in beta.
The version may never be below **4.42**, not 4.24: the first fix of CVE-2026-73080 could be got round (CVE-2026-129851).

## One setting in the API

The AWS library puts the checksum of an **empty** file into every signed upload link (`x-amz-checksum-crc32=AAAAAA==`), as it does
not know the file yet. MinIO ignored it. SeaweedFS checks it, and refuses every upload with 400 `BadDigest`. So `StorageService`
makes its S3 client with `requestChecksumCalculation: 'WHEN_REQUIRED'`, the library's own setting for this (agreed on 1 Jan 2027).
It is on the server only; no phone needs a new app.

## What it was held to

| Check                                                                       | Result                                          |
| --------------------------------------------------------------------------- | ----------------------------------------------- |
| Signed upload and download; range; the name to save as                      | pass                                            |
| A longer, a shorter file, another content type, an expired link             | refused, nothing stored                         |
| CORS                                                                        | our two sites only                              |
| The API's user: another bucket, or making one                               | refused                                         |
| Without a signature: read, write, delete, list, and the user administration | refused                                         |
| 1,000 files of 300 kB, then `kill -9` and a start                           | all there, none changed; ready again after 17 s |
| Memory                                                                      | 130 MB idle, 300 to 345 MB after those files    |
| Files backup with rclone, files deleted, copied back                        | 1,002 files, 0 differences                      |

CI repeats these, but for the memory and the name to save as, on the running server kit (`infra/file-store/check.mjs`, `server-kit.yml`), with 20 files
for the hard stop. `infra/dokploy/check.mjs` checks that the proxy reaches port 9000 and our bucket only, and the version.

## How it runs

SeaweedFS opens its S3 port and the S3 server's gRPC port on one address. So in our image all its ports are on loopback, and
`start.mjs` passes port 9000 on to S3: from another container only 9000 answers. There is no administrator key. Every file is
written through to the disk, and its telemetry is off.
