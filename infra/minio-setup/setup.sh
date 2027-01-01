#!/bin/sh
# Every deploy runs this again; it changes nothing that is right already.
set -eu
mc mb --ignore-existing "store/$S3_BUCKET"
mc anonymous set none "store/$S3_BUCKET"
cat >/tmp/policy.json <<JSON
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["s3:ListBucket","s3:GetBucketLocation"],"Resource":["arn:aws:s3:::$S3_BUCKET"]},
 {"Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject"],"Resource":["arn:aws:s3:::$S3_BUCKET/*"]}]}
JSON
mc admin policy create store dip-ledger-api /tmp/policy.json
mc admin user add store "$S3_ACCESS_KEY_ID" "$S3_SECRET_ACCESS_KEY"
mc admin policy attach store dip-ledger-api --user "$S3_ACCESS_KEY_ID" 2>/dev/null ||
  mc admin policy entities store --user "$S3_ACCESS_KEY_ID" | grep -q dip-ledger-api
echo "Bucket $S3_BUCKET is ready."
