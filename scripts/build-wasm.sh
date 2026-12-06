#!/usr/bin/env bash
# Build the shipped WASM module: wasm/rustqs.wasm
set -euo pipefail
cd "$(dirname "$0")/.."
rustup target list --installed | grep -qx wasm32-unknown-unknown \
  || { echo "missing target: rustup target add wasm32-unknown-unknown" >&2; exit 1; }
mkdir -p wasm
cargo build -p rustqs-wasm --target wasm32-unknown-unknown --profile wasm
out=target/wasm32-unknown-unknown/wasm/rustqs_wasm.wasm
if command -v wasm-opt >/dev/null; then
  wasm-opt -O3 --enable-simd --enable-bulk-memory --enable-sign-ext --enable-nontrapping-float-to-int \
    "$out" -o wasm/rustqs.wasm
else
  echo "note: wasm-opt not found; shipping unoptimised module" >&2
  cp "$out" wasm/rustqs.wasm
fi
printf 'wasm/rustqs.wasm: %s bytes (%s gzipped)\n' "$(wc -c < wasm/rustqs.wasm)" "$(gzip -9c wasm/rustqs.wasm | wc -c)"
