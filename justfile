gen-api:
	cargo run -p orch-cloud-harness --bin export_openapi
	cargo run -p orch-core --no-default-features --features openapi --bin export_kotlin
	cargo run -p orch --features bindings --bin export_bindings
	pnpm --filter @orch/api-client gen

build-android-core:
	bash scripts/build-android-core.sh
