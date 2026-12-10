#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
JNI_DIR="$ROOT/apps/mobile/app/src/main/jniLibs"
KT_DIR="$ROOT/apps/mobile/app/src/main/java"
mkdir -p "$JNI_DIR" "$KT_DIR"
export CARGO_INCREMENTAL=0
if [[ -n "${ANDROID_NDK_LATEST_HOME:-}" ]]; then
  export ANDROID_NDK_HOME="$ANDROID_NDK_LATEST_HOME"
  export ANDROID_NDK_ROOT="$ANDROID_NDK_LATEST_HOME"
fi
export CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS="${CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS:-} -C link-arg=-Wl,-z,max-page-size=16384 -C link-arg=-Wl,-z,common-page-size=16384"
cargo ndk --platform 24 -t arm64-v8a -o "$JNI_DIR" \
  build --manifest-path "$ROOT/Cargo.toml" -p orch-client-core --no-default-features --features uniffi --release
ANDROID_SO="$JNI_DIR/arm64-v8a/liborch_client_core.so"
test -s "$ANDROID_SO"
cargo run --manifest-path "$ROOT/Cargo.toml" -p orch-client-core --no-default-features --features bindgen --bin uniffi-bindgen -- \
  generate --library "$ANDROID_SO" \
  --language kotlin \
  --no-format \
  --out-dir "$KT_DIR"
test -f "$KT_DIR/uniffi/orch_client_core/orch_client_core.kt"
PROTOCOL_KT="$KT_DIR/com/orch/app/protocol/OrchProtocol.kt"
cargo run --manifest-path "$ROOT/Cargo.toml" -p orch-core --no-default-features --features openapi --bin export_kotlin -- "$PROTOCOL_KT"
test -s "$PROTOCOL_KT"
