#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

cargo run -p orch-protocol --features ts --bin export_ts
git diff --exit-code apps/ui/src/lib/generated

cargo check -p orch-protocol -p orch-engine -p orch-runtime-local -p orch-runtime-cloud
cargo check -p orchd --features local
cargo check -p orch-cloud-harness
cargo check -p orch-client-core --features uniffi
cargo check --target wasm32-unknown-unknown -p orch-client-core --features wasm

npm --prefix apps/ui run typecheck
