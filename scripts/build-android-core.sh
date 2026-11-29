#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
JNI_DIR="$ROOT/apps/mobile/app/src/main/jniLibs"
KT_DIR="$ROOT/apps/mobile/app/src/main/java"
mkdir -p "$JNI_DIR" "$KT_DIR"
cargo ndk --platform 24 -t arm64-v8a -t armeabi-v7a -t x86_64 -o "$JNI_DIR" \
  build --manifest-path "$ROOT/Cargo.toml" -p orch-client-core --features uniffi --release
cargo run --manifest-path "$ROOT/Cargo.toml" -p orch-client-core --features bindgen --bin uniffi-bindgen -- \
  generate --library "$JNI_DIR/arm64-v8a/liborch_client_core.so" \
  --language kotlin \
  --out-dir "$KT_DIR"
