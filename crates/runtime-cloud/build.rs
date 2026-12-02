use std::env;
use std::error::Error;
use std::fs;
use std::path::PathBuf;

use prost::Message;

fn main() -> Result<(), Box<dyn Error>> {
    println!("cargo:rerun-if-changed=proto/filesystem/filesystem.proto");
    println!("cargo:rerun-if-changed=proto/process/process.proto");

    let protos = [
        "proto/filesystem/filesystem.proto",
        "proto/process/process.proto",
    ];
    let file_descriptors = protox::compile(protos, ["proto"])?;
    let descriptor_path = PathBuf::from(env::var("OUT_DIR")?).join("envd_descriptor.bin");
    fs::write(&descriptor_path, file_descriptors.encode_to_vec())?;

    tonic_prost_build::configure()
        .build_server(false)
        .build_client(true)
        .build_transport(false)
        .file_descriptor_set_path(&descriptor_path)
        .skip_protoc_run()
        .compile_protos(&protos, &["proto"])?;

    Ok(())
}
