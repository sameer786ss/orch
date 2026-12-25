use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use orch_protocol::build_openapi_document;

fn resolve_repo_root() -> Result<PathBuf, String> {
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    manifest_dir
        .parent()
        .and_then(Path::parent)
        .map(Path::to_path_buf)
        .ok_or_else(|| "Unable to resolve repository root from CARGO_MANIFEST_DIR".to_string())
}

fn main() -> ExitCode {
    let check_only = std::env::args().any(|arg| arg == "--check");
    let repo_root = match resolve_repo_root() {
        Ok(root) => root,
        Err(err) => {
            eprintln!("{err}");
            return ExitCode::FAILURE;
        }
    };

    let openapi_json = match serde_json::to_string_pretty(&build_openapi_document()) {
        Ok(s) => format!("{s}\n"),
        Err(err) => {
            eprintln!("Failed to serialize OpenAPI spec: {err}");
            return ExitCode::FAILURE;
        }
    };

    let rel = "packages/api-client/openapi.json";
    let full = repo_root.join(rel);

    if check_only {
        let existing = fs::read_to_string(&full).unwrap_or_default();
        if existing != openapi_json {
            eprintln!("Contract drift detected: {rel}");
            eprintln!("Run `cargo run -p orch-codegen` to regenerate OpenAPI spec.");
            return ExitCode::FAILURE;
        }
        println!("OpenAPI contract is up to date.");
        return ExitCode::SUCCESS;
    }

    if let Some(parent) = full.parent()
        && let Err(err) = fs::create_dir_all(parent)
    {
        eprintln!("Failed to create directory {}: {err}", parent.display());
        return ExitCode::FAILURE;
    }
    if let Err(err) = fs::write(&full, openapi_json) {
        eprintln!("Failed to write {rel}: {err}");
        return ExitCode::FAILURE;
    }
    println!("Generated: {rel}");

    ExitCode::SUCCESS
}
