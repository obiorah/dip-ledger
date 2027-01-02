#!/usr/bin/env bash
# NFR-05: looks for keys and passwords in the commits of a branch that main does not have. CI runs it on every pull request.
#
#   scripts/check-secrets.sh origin/main HEAD
#
# It names the file, the line and the kind, and never prints the value. A value that is no secret, in a test for example, gets
# the comment "gitleaks:allow" on its line. A real one was public from the moment it was pushed: replace it at the provider first.
set -euo pipefail
base=${1:?the branch to compare with} head=${2:?the last commit to read}

version=8.30.1
checksum=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb # gitleaks_${version}_linux_x64.tar.gz

folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
curl --fail --silent --show-error --location --retry 3 --output "$folder/gitleaks.tar.gz" \
  "https://github.com/gitleaks/gitleaks/releases/download/v$version/gitleaks_${version}_linux_x64.tar.gz"
echo "$checksum  $folder/gitleaks.tar.gz" | sha256sum --check --quiet
tar --extract --gzip --file "$folder/gitleaks.tar.gz" --directory "$folder" gitleaks

# A merge is read too: only what was written by hand to solve it, not what main brought.
"$folder/gitleaks" git --no-banner --redact --verbose --log-opts="--remerge-diff $base..$head" .
