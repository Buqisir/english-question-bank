#!/usr/bin/env bash
# Download the pinned Open Dictionary v2.0 release asset and build data/paper-dictionary/eqb-dictionary.sqlite.
# Idempotent: skips when the built file matches the pinned upstream and the current build script.
# Used by cloud setup (.agents/cloud-import-setup.sh) so cloud walks run T8 (typo check) instead of
# skipping it (2026-12-10: the cloud environment had no dictionary; the server builds its own copy).
#
# Licence: upstream code MIT, dictionary data CC BY-SA 4.0 (server/paper-dictionary/ATTRIBUTION.md).
# The data stays under data/ (git-ignored) and is never committed or redistributed from this repo.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

UPSTREAM_URL=https://github.com/ahpxex/open-dictionary/releases/download/v2.0/distribution.sqlite.gz
# sha256 of the v2.0 asset, measured 2026-12-10 (216,962,932 bytes; gzip of a 906 MB distribution.sqlite).
UPSTREAM_SHA256=b8031d1b2e39019a520bcea3a7b84d5dff7df026f13310e5d8dc0eb044df07f3

out=data/paper-dictionary
gz=$out/upstream/distribution.sqlite.gz
stamp=$out/.eqb-build.sha256
want="$(cat scripts/build-paper-dictionary.mjs shared/paper-dictionary/constants.mjs | sha256sum | cut -d' ' -f1) $UPSTREAM_SHA256"

if [[ -s $out/eqb-dictionary.sqlite && -f $stamp && "$(cat "$stamp")" == "$want" ]]; then
  echo "[paper-dictionary] current"
  exit 0
fi

mkdir -p "$out/upstream"
if [[ ! -f $gz ]] || ! echo "$UPSTREAM_SHA256  $gz" | sha256sum --check --status; then
  echo "[paper-dictionary] downloading Open Dictionary v2.0 (~217 MB)"
  curl -fsSL --retry 3 -o "$gz.part" "$UPSTREAM_URL"
  if ! echo "$UPSTREAM_SHA256  $gz.part" | sha256sum --check --status; then
    rm -f "$gz.part"
    echo "[paper-dictionary] checksum mismatch for $UPSTREAM_URL; refusing to build" >&2
    exit 1
  fi
  mv -f "$gz.part" "$gz"
fi

rm -f "$stamp" "$out/upstream/distribution.sqlite"
node scripts/build-paper-dictionary.mjs >/dev/null
# The unpacked upstream file is 906 MB and only the build reads it.
rm -f "$out/upstream/distribution.sqlite"
echo "$want" > "$stamp"
echo "[paper-dictionary] built $out/eqb-dictionary.sqlite ($(du -h "$out/eqb-dictionary.sqlite" | cut -f1))"
