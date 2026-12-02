use std::fs;
use std::path::PathBuf;

fn main() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let out_path = manifest_dir.join("../../packages/api-client/openapi.json");
    if let Some(parent) = out_path.parent() {
        fs::create_dir_all(parent).expect("create packages/api-client directory");
    }
    let bytes = orch_cloud_lib::shared::openapi::build_spec_json();
    fs::write(&out_path, bytes).expect("write openapi.json");
    println!("Wrote {}", out_path.display());
}
