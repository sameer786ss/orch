use std::path::PathBuf;

fn main() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let out_path = manifest_dir.join("../../ui/src/lib/bindings.ts");
    orch_lib::export_bindings_to(&out_path);
    println!("Wrote {}", out_path.display());
}
