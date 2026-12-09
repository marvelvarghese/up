#!/usr/bin/env bash
# Rebuild pkg/ in the pinned build image. Needs Docker and nothing else: no
# Rust on the host.
#
#   scripts/build-in-docker.sh            write packages/crypto/pkg (commit it)
#   OUT=/abs/dir scripts/build-in-docker.sh   write somewhere else (CI does,
#                                             to compare with the committed one)
#
# The cargo caches live in named volumes so a second build takes seconds.
# CI=1 skips them: a clean runner must build from nothing.
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="${UP_CRYPTO_IMAGE:-up-crypto-build}"

docker build -t "$IMAGE" "$HERE"

args=(--rm -v "$HERE":/src)
if [ -z "${CI:-}" ]; then
  args+=(-v up-cargo-registry:/usr/local/cargo/registry -v up-cargo-git:/usr/local/cargo/git -v up-crypto-target:/target)
fi
if [ -n "${OUT:-}" ]; then
  mkdir -p "$OUT"
  args+=(-v "$OUT":/out -e OUT_DIR=/out)
fi

docker run "${args[@]}" "$IMAGE"
