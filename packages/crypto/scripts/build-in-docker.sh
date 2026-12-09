#!/usr/bin/env bash
# Rebuild pkg/ in the pinned build image. Needs Docker and nothing else: no
# Rust on the host.
#
#   scripts/build-in-docker.sh                rewrite packages/crypto/pkg (commit it)
#   OUT=/abs/dir scripts/build-in-docker.sh   write somewhere else (CI does,
#                                             to compare with the committed one)
#
# The image always runs as linux/amd64, whatever the host is. rustc's output
# for wasm32 depends on the machine it runs on (an arm64 build of this module
# is a different size from an x86_64 one), so the canonical module is the
# linux/amd64 build: the one a GitHub runner makes natively, and an Apple
# silicon Mac makes under emulation, to the same bytes (about twelve minutes
# from cold, most of it compiling wasm-bindgen's CLI into the image).
#
# The cargo caches live in named volumes so a second build takes seconds.
# CI=1 skips them: a clean runner must build from nothing.
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
PLATFORM="linux/amd64"
IMAGE="${UP_CRYPTO_IMAGE:-up-crypto-build-amd64}"

docker build --platform "$PLATFORM" -t "$IMAGE" "$HERE"

args=(--rm --platform "$PLATFORM" -v "$HERE":/src)
if [ -z "${CI:-}" ]; then
  args+=(-v up-cargo-registry:/usr/local/cargo/registry -v up-cargo-git:/usr/local/cargo/git -v up-crypto-target-amd64:/target)
fi
if [ -n "${OUT:-}" ]; then
  mkdir -p "$OUT"
  args+=(-v "$OUT":/out -e OUT_DIR=/out)
fi

docker run "${args[@]}" "$IMAGE"
