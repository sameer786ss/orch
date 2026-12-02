#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
JNI_DIR="$ROOT/apps/mobile/app/src/main/jniLibs"
KT_DIR="$ROOT/apps/mobile/app/src/main/java"
mkdir -p "$JNI_DIR" "$KT_DIR"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS="${CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS:-} -C link-arg=-Wl,-z,max-page-size=16384 -C link-arg=-Wl,-z,common-page-size=16384"
cargo ndk --platform 24 -t arm64-v8a -o "$JNI_DIR" \
  build --manifest-path "$ROOT/Cargo.toml" -p orch-client-core --no-default-features --features uniffi --release
cargo build --manifest-path "$ROOT/Cargo.toml" -p orch-client-core --no-default-features --features uniffi --lib
HOST_LIB="$ROOT/target/debug/liborch_client_core.so"
[[ -f "$HOST_LIB" ]] || HOST_LIB="$ROOT/target/debug/liborch_client_core.dylib"
cargo run --manifest-path "$ROOT/Cargo.toml" -p orch-client-core --no-default-features --features bindgen --bin uniffi-bindgen -- \
  generate --library "$HOST_LIB" \
  --language kotlin \
  --out-dir "$KT_DIR"
test -f "$KT_DIR/uniffi/orch_client_core/orch_client_core.kt"
test -f "$KT_DIR/uniffi/orch_protocol/orch_protocol.kt"
