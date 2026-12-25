use std::collections::HashSet;
use std::sync::RwLock;

use orch_protocol::{
    DirEntryDto, FileSearchMatchDto, FileSearchResponseDto, MAX_SEARCH_RESULTS, ViewerKind,
    basename_of_path, classify_viewer_kind, file_ext, normalize_workspace_path, resolve_file_mime,
    to_relative_workspace_path,
};

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn path_basename(file_path: &str) -> String {
    basename_of_path(file_path)
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn path_ext(file_path: &str) -> String {
    file_ext(file_path)
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn client_classify_viewer_kind(
    file_path: &str,
    mime: Option<String>,
    is_binary: bool,
) -> ViewerKind {
    classify_viewer_kind(file_path, mime.as_deref(), is_binary)
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn client_resolve_file_mime(file_path: &str, override_mime: Option<String>) -> String {
    resolve_file_mime(file_path, override_mime.as_deref())
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn client_normalize_workspace_path(workspace_root: Option<String>, raw: &str) -> String {
    normalize_workspace_path(workspace_root.as_deref(), raw)
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn client_to_relative_workspace_path(file_path: &str, workspace_root: Option<String>) -> String {
    to_relative_workspace_path(file_path, workspace_root.as_deref())
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn search_file_names(paths: &[String], query: &str, limit: u32) -> Vec<String> {
    let needle = query.trim().to_ascii_lowercase();
    let cap = limit as usize;
    if needle.is_empty() {
        return paths.iter().take(cap).cloned().collect();
    }
    let mut prefix_or_basename = Vec::new();
    let mut substring = Vec::new();
    for path in paths {
        let lower = path.to_ascii_lowercase();
        let base = basename_of_path(&lower);
        if base.starts_with(&needle) || lower.starts_with(&needle) {
            prefix_or_basename.push(path.clone());
        } else if lower.contains(&needle) {
            substring.push(path.clone());
        }
    }
    prefix_or_basename.extend(substring);
    prefix_or_basename.truncate(cap);
    prefix_or_basename
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn merge_files_and_content(
    needle: &str,
    file_paths: Vec<String>,
    content_matches: Vec<FileSearchMatchDto>,
    content_truncated: bool,
) -> FileSearchResponseDto {
    let lower_needle = needle.trim().to_ascii_lowercase();
    let mut matches: Vec<FileSearchMatchDto> = if lower_needle.is_empty() {
        Vec::new()
    } else {
        search_file_names(&file_paths, &lower_needle, MAX_SEARCH_RESULTS as u32)
            .into_iter()
            .map(|path| FileSearchMatchDto {
                path,
                line: None,
                text: None,
            })
            .collect()
    };
    matches.extend(content_matches);
    let truncated = content_truncated || matches.len() > MAX_SEARCH_RESULTS;
    matches.truncate(MAX_SEARCH_RESULTS);
    FileSearchResponseDto { matches, truncated }
}

#[cfg_attr(not(target_arch = "wasm32"), derive(uniffi::Object))]
pub struct WorkspaceFileIndex {
    entries: RwLock<Vec<DirEntryDto>>,
    file_paths: RwLock<Vec<String>>,
}

impl Default for WorkspaceFileIndex {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
impl WorkspaceFileIndex {
    #[cfg_attr(not(target_arch = "wasm32"), uniffi::constructor)]
    #[must_use]
    pub fn new() -> Self {
        Self {
            entries: RwLock::new(Vec::new()),
            file_paths: RwLock::new(Vec::new()),
        }
    }

    pub fn replace_entries(&self, next_entries: Vec<DirEntryDto>) {
        let mut seen = HashSet::new();
        let mut paths = Vec::new();
        for entry in &next_entries {
            if !entry.is_dir && seen.insert(entry.path.clone()) {
                paths.push(entry.path.clone());
            }
        }
        paths.sort_by_key(|p| p.to_ascii_lowercase());
        if let Ok(mut guard) = self.entries.write() {
            *guard = next_entries;
        }
        if let Ok(mut guard) = self.file_paths.write() {
            *guard = paths;
        }
    }

    pub fn apply_changed_paths(&self, paths: Vec<String>) {
        if paths.is_empty() {
            return;
        }
        if let (Ok(mut file_guard), Ok(mut entry_guard)) =
            (self.file_paths.write(), self.entries.write())
        {
            let mut existing_paths: HashSet<String> = file_guard.iter().cloned().collect();
            for raw in paths {
                let clean = normalize_workspace_path(None, &raw);
                if clean.is_empty() {
                    continue;
                }
                if existing_paths.insert(clean.clone()) {
                    file_guard.push(clean.clone());
                    entry_guard.push(DirEntryDto {
                        name: basename_of_path(&clean),
                        path: clean,
                        is_dir: false,
                        size_bytes: None,
                        modified_at: None,
                    });
                }
            }
            file_guard.sort_by_key(|p| p.to_ascii_lowercase());
        }
    }

    #[must_use]
    pub fn all_file_paths(&self) -> Vec<String> {
        self.file_paths
            .read()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    #[must_use]
    pub fn all_entries(&self) -> Vec<DirEntryDto> {
        self.entries
            .read()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    #[must_use]
    pub fn search_names(&self, query: &str, limit: u32) -> Vec<String> {
        let paths = self.all_file_paths();
        search_file_names(&paths, query, limit)
    }

    #[must_use]
    pub fn merge_search(
        &self,
        needle: &str,
        content_matches: Vec<FileSearchMatchDto>,
        content_truncated: bool,
    ) -> FileSearchResponseDto {
        let paths = self.all_file_paths();
        merge_files_and_content(needle, paths, content_matches, content_truncated)
    }
}
