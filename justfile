gen-api:
	cargo run -p orch-cloud-harness --bin export_openapi
	cargo run -p orch --bin export_bindings
	pnpm --filter @orch/api-client gen

build-android-core:
	bash scripts/build-android-core.sh
