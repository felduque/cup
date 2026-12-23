#!/bin/sh
# Fetch the sandbox profile matching the Playwright lock. Never run unconfined.
set -eu
cd "$(dirname "$0")/../.."
umask 077
dir=.local/docker
mkdir -p "$dir"
file="$dir/seccomp.json"
sha=cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849
check() {
  if command -v sha256sum >/dev/null; then
    printf '%s  %s\n' "$sha" "$1" | sha256sum -c -
  else
    printf '%s  %s\n' "$sha" "$1" | shasum -a 256 -c -
  fi
}
if [ -f "$file" ]; then
  check "$file"
  exit
fi
tmp=$(mktemp "$dir/profile.XXXXXXXX")
trap 'rm -f "$tmp"' EXIT
curl -q -fsS --max-time 30 --proto '=https' \
  https://raw.githubusercontent.com/microsoft/playwright/v1.66.1/utils/docker/seccomp_profile.json \
  -o "$tmp"
check "$tmp"
mv "$tmp" "$file"
