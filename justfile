export-ts:
	cargo run -p orch-protocol --features ts --bin export_ts

build-wasm:
	cargo build --target wasm32-unknown-unknown --release -p orch-client-core --features wasm
	wasm-bindgen --target web --out-dir apps/ui/src/lib/wasm target/wasm32-unknown-unknown/release/orch_client_core.wasm

build-android-core:
	bash scripts/build-android-core.sh

check-contracts:
	bash scripts/check-contracts.sh
