# ADR 0035: SeaweedFS in place of MinIO

Date: 1 Jan 2027. Status: **stopped, waiting for a decision**. Obiorah said yes to the change; one check failed, and the order
was to stop then. Nothing uses `infra/file-store/` yet. Serves NFR-12.

## Why

MinIO is archived and gets no security fixes. SeaweedFS is under the Apache licence 2.0 and released often (4.60 is the newest).
RustFS is closer to MinIO, but its stable versions are new and it had several serious sign-in faults while in beta.
The version may never be below **4.42**, not 4.24: the first fix of CVE-2026-73080 could be got round (CVE-2026-129851).

## The check that failed: an upload with a signed link

The AWS library puts the checksum of an **empty** file into every signed upload link (`x-amz-checksum-crc32=AAAAAA==`), as it does
not know the file yet. MinIO ignores it. SeaweedFS checks it, and refuses every upload with 400 `BadDigest`. The fault is in our link.

**Proposal:** `requestChecksumCalculation: 'WHEN_REQUIRED'` where `StorageService` makes its S3 client. It is a setting of the
library for this case, one line on the server; no phone needs a new app. It was not put in, as the order was to change nothing in
the app's code for this.

## Everything else on the list, with that setting in the probe only

| Check                                                                       | Result                                            |
| --------------------------------------------------------------------------- | ------------------------------------------------- |
| Signed upload and download; range; the name to save as                      | pass                                              |
| A longer, a shorter file, another content type, an expired link             | refused, nothing stored                           |
| CORS                                                                        | our two sites only                                |
| The API's user: another bucket, or making one                               | refused                                           |
| Without a signature: read, write, delete, list, and the user administration | refused                                           |
| 1,000 files of 300 kB, then `kill -9` and a start                           | all there, none changed; ready again after 17 s   |
| Memory                                                                      | 130 MB idle, 300 to 345 MB after those files      |
| Files backup with rclone, files deleted, copied back                        | 1,002 files, 0 differences                        |
| `storage.test.ts` and the documents tests                                   | 14 of 14 (without the setting 6 fail, that check) |

## How it runs

SeaweedFS opens its S3 port and the S3 server's gRPC port on one address. So in our image all its ports are on loopback, and
`start.mjs` passes port 9000 on to S3: from another container only 9000 answers. There is no administrator key. Every file is
written through to the disk, and its telemetry is off.
