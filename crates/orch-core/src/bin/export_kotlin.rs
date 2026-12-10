use std::env;
use std::fs;
use std::path::PathBuf;

use utoipa::OpenApi;

use orch_core::wire::kotlin::render_kotlin;
use orch_core::wire::schema::WireSchemas;

fn main() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let out_path = env::args_os()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            manifest_dir
                .join("../../apps/mobile/app/src/main/java/com/orch/app/protocol/OrchProtocol.kt")
        });

    if let Some(parent) = out_path.parent() {
        fs::create_dir_all(parent).expect("create Kotlin protocol directory");
    }

    let doc = WireSchemas::openapi();
    let kotlin = render_kotlin(&doc, "com.orch.app.protocol")
        .expect("render Kotlin protocol from WireSchemas");

    fs::write(&out_path, kotlin).expect("write OrchProtocol.kt");
    println!("Wrote {}", out_path.display());
}
