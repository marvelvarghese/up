#!/usr/bin/env bash
# Build the WebAssembly module. Runs INSIDE the build image (see ../Dockerfile);
# scripts/build-in-docker.sh is the command to run on a workstation or in CI.
#
#   OUT_DIR   where the module is written (default: /src/pkg, the committed one)
#
# Writes up_crypto_bg.wasm, its JS glue and types, integrity.json and SHA256SUMS.
set -euo pipefail

SRC="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="${OUT_DIR:-$SRC/pkg}"
TARGET_DIR="${CARGO_TARGET_DIR:-$SRC/rust/target}"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

# getrandom's entropy source on wasm32-unknown-unknown is opt-in, by cfg.
export RUSTFLAGS='--cfg getrandom_backend="wasm_js"'
# No timestamps from the environment in anything a build script emits.
export SOURCE_DATE_EPOCH=0

cargo build --manifest-path "$SRC/rust/Cargo.toml" --locked --release \
  --target wasm32-unknown-unknown

wasm-bindgen --target web --out-dir "$STAGE" --out-name up_crypto \
  "$TARGET_DIR/wasm32-unknown-unknown/release/up_crypto.wasm"

# -Oz: the module is downloaded on every cold load; size is the constraint.
wasm-opt -Oz "$STAGE/up_crypto_bg.wasm" -o "$STAGE/up_crypto_bg.opt.wasm"
mv "$STAGE/up_crypto_bg.opt.wasm" "$STAGE/up_crypto_bg.wasm"

# The subresource-integrity value the worker fetches the module with: the
# JavaScript that loads the module carries the hash of the module it expects.
printf '{ "wasm": "sha256-%s" }\n' \
  "$(openssl dgst -sha256 -binary "$STAGE/up_crypto_bg.wasm" | openssl base64 -A)" > "$STAGE/integrity.json"

FILES=(integrity.json up_crypto.d.ts up_crypto.js up_crypto_bg.wasm up_crypto_bg.wasm.d.ts)
mkdir -p "$OUT_DIR"
(cd "$OUT_DIR" && rm -f "${FILES[@]}" SHA256SUMS)
(cd "$STAGE" && cp "${FILES[@]}" "$OUT_DIR/")
(cd "$OUT_DIR" && sha256sum "${FILES[@]}" > SHA256SUMS)

echo "built $OUT_DIR:"
cat "$OUT_DIR/SHA256SUMS"
echo "wasm: $(wc -c < "$OUT_DIR/up_crypto_bg.wasm") bytes, $(gzip -9 -c "$OUT_DIR/up_crypto_bg.wasm" | wc -c) gzipped"
