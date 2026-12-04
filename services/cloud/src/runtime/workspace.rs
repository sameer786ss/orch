use orch_core::config::CLOUD_SCRATCH_WORKSPACE;
use orch_core::error::{AppError, AppResult};
use orch_core::util::sha256_hex;

use crate::runtime::config;

const CLOUD_WORKSPACE_PREFIX: &str = "cloud://";

#[derive(Debug, Clone)]
pub struct CloudWorkspace {
    pub uri: String,
    pub name: String,
    pub repo_dir: String,
    pub repo_url: String,
    pub is_scratch: bool,
}

pub fn workspace_doc_id(user_id: &str, workspace_uri: &str) -> String {
    sha256_hex(format!("{user_id}\0{workspace_uri}").as_bytes())
}

fn sanitize_slug(input: &str) -> String {
    let mut slug = String::new();
    for ch in input.trim().chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
            slug.push(ch);
        } else if (ch.is_whitespace() || ch == '/') && !slug.ends_with('-') {
            slug.push('-');
        }
    }
    slug.trim_matches(|c| c == '-' || c == '.').to_string()
}

pub fn scratch() -> CloudWorkspace {
    CloudWorkspace {
        uri: CLOUD_SCRATCH_WORKSPACE.to_string(),
        name: "scratch".to_string(),
        repo_dir: format!("{}/scratch", config::WORKSPACE_ROOT),
        repo_url: String::new(),
        is_scratch: true,
    }
}

pub fn from_create(
    name: &str,
    path: Option<&str>,
    repo_url: Option<&str>,
) -> AppResult<CloudWorkspace> {
    let display_name = name.trim();
    if display_name.is_empty() {
        return Err(AppError::bad_request("Project name is required."));
    }
    let folder_source = path
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(display_name);
    let slug = sanitize_slug(folder_source);
    if slug.is_empty() || slug == "." || slug == ".." {
        return Err(AppError::bad_request("Invalid project folder name."));
    }
    if slug.eq_ignore_ascii_case("scratch") {
        return Err(AppError::bad_request(
            "'scratch' is reserved for general conversations.",
        ));
    }
    let clean_repo_url = repo_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_default()
        .to_string();
    Ok(CloudWorkspace {
        uri: format!("{CLOUD_WORKSPACE_PREFIX}projects/{slug}"),
        name: display_name.to_string(),
        repo_dir: format!("{}/{slug}", config::WORKSPACE_ROOT),
        repo_url: clean_repo_url,
        is_scratch: false,
    })
}

pub fn normalize(input: &str) -> AppResult<CloudWorkspace> {
    let trimmed = input.trim().trim_end_matches('/');
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case(CLOUD_SCRATCH_WORKSPACE)
        || trimmed.eq_ignore_ascii_case("scratch")
    {
        return Ok(scratch());
    }

    let without_scheme = trimmed
        .strip_prefix(CLOUD_WORKSPACE_PREFIX)
        .unwrap_or(trimmed)
        .trim_matches('/');

    if without_scheme.eq_ignore_ascii_case("scratch") {
        return Ok(scratch());
    }

    let raw_folder = without_scheme
        .strip_prefix("projects/")
        .unwrap_or(without_scheme);
    let leaf = raw_folder.rsplit('/').next().unwrap_or(raw_folder);
    let slug = sanitize_slug(leaf);
    if slug.is_empty() || slug == "." || slug == ".." {
        return Err(AppError::bad_request("Invalid cloud workspace path."));
    }

    let uri = if without_scheme.starts_with("projects/") || !without_scheme.contains('/') {
        format!("{CLOUD_WORKSPACE_PREFIX}projects/{slug}")
    } else {
        format!("{CLOUD_WORKSPACE_PREFIX}{without_scheme}")
    };

    Ok(CloudWorkspace {
        uri,
        name: slug.clone(),
        repo_dir: format!("{}/{slug}", config::WORKSPACE_ROOT),
        repo_url: String::new(),
        is_scratch: false,
    })
}
