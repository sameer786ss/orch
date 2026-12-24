mod kotlin;
mod ts;

use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use orch_protocol::build_openapi_document;

/// A value as a JSON literal, which is also valid TypeScript and Kotlin for strings and string arrays.
fn json_literal<T: serde::Serialize + ?Sized>(value: &T) -> String {
    serde_json::json!(value).to_string()
}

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

    let targets: Vec<(&str, String)> = vec![
        ("packages/api-client/openapi.json", openapi_json),
        ("packages/api-client/src/protocol.ts", ts::generate_ts_protocol()),
        (
            "apps/mobile/app/src/main/java/com/orch/app/protocol/OrchConstants.kt",
            kotlin::generate_kotlin_constants(),
        ),
        (
            "apps/mobile/app/src/main/java/com/orch/app/protocol/OrchStreamEvents.kt",
            kotlin::generate_kotlin_events(),
        ),
    ];

    if check_only {
        let mut drifted = false;
        for (rel, expected) in &targets {
            let full = repo_root.join(rel);
            let existing = fs::read_to_string(&full).unwrap_or_default();
            if existing != *expected {
                eprintln!("Contract drift detected: {rel}");
                drifted = true;
            }
        }
        if drifted {
            eprintln!("Run `cargo run -p orch-codegen` to regenerate OpenAPI, TS, & Kotlin contracts.");
            return ExitCode::FAILURE;
        }
        println!("Protocol OpenAPI, TS, & Kotlin contracts are up to date.");
        return ExitCode::SUCCESS;
    }

    for (rel, content) in &targets {
        let full = repo_root.join(rel);
        if let Some(parent) = full.parent()
            && let Err(err) = fs::create_dir_all(parent)
        {
            eprintln!("Failed to create directory {}: {err}", parent.display());
            return ExitCode::FAILURE;
        }
        if let Err(err) = fs::write(&full, content) {
            eprintln!("Failed to write {rel}: {err}");
            return ExitCode::FAILURE;
        }
        println!("Generated: {rel}");
    }

    ExitCode::SUCCESS
}
