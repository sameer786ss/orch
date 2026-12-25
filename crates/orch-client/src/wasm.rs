use orch_protocol::{
    ClientLimitsDto, DirEntryDto, FileSearchMatchDto, ModelModalitiesDto, RunInfoDto,
    ThreadSnapshotResponseDto, TimelineBlockDto, UserEventDto,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_wasm_bindgen::{Serializer, from_value};
use wasm_bindgen::prelude::*;

use crate::approvals::approval_options_for_command;
use crate::attachments::{client_classify_attachment_modality, validate_attachments};
use crate::files::{
    WorkspaceFileIndex, client_classify_viewer_kind, client_normalize_workspace_path,
    client_resolve_file_mime, client_to_relative_workspace_path, merge_files_and_content,
    path_basename, path_ext, search_file_names,
};
use crate::format::{
    format_budget_reset_date, format_duration_seconds, format_relative_iso,
    format_relative_time_ms, format_tokens, format_usd,
};
use crate::models::{ClientAttachmentCandidate, get_client_constants};
use crate::timeline::{TimelineEngine, client_project_timeline_rows};

fn to_js<T: Serialize + ?Sized>(value: &T) -> Result<JsValue, JsValue> {
    value
        .serialize(&Serializer::json_compatible())
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

fn parse_js<T: DeserializeOwned>(value: JsValue) -> Result<T, JsValue> {
    from_value(value).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen(js_name = getClientConstants)]
pub fn wasm_get_client_constants() -> Result<JsValue, JsValue> {
    to_js(&get_client_constants())
}

#[wasm_bindgen(js_name = basenameOfPath)]
pub fn wasm_basename_of_path(path: &str) -> String {
    path_basename(path)
}

#[wasm_bindgen(js_name = fileExt)]
pub fn wasm_file_ext(path: &str) -> String {
    path_ext(path)
}

#[wasm_bindgen(js_name = classifyViewerKind)]
pub fn wasm_classify_viewer_kind(
    file_path: &str,
    mime: Option<String>,
    is_binary: bool,
) -> Result<String, JsValue> {
    let kind = client_classify_viewer_kind(file_path, mime, is_binary);
    let json = serde_json::to_value(kind).map_err(|e| JsValue::from_str(&e.to_string()))?;
    Ok(json.as_str().unwrap_or("text").to_string())
}

#[wasm_bindgen(js_name = resolveFileMime)]
pub fn wasm_resolve_file_mime(file_path: &str, override_mime: Option<String>) -> String {
    client_resolve_file_mime(file_path, override_mime)
}

#[wasm_bindgen(js_name = normalizeWorkspacePath)]
pub fn wasm_normalize_workspace_path(workspace_root: Option<String>, raw: &str) -> String {
    client_normalize_workspace_path(workspace_root, raw)
}

#[wasm_bindgen(js_name = toRelativeWorkspacePath)]
pub fn wasm_to_relative_workspace_path(file_path: &str, workspace_root: Option<String>) -> String {
    client_to_relative_workspace_path(file_path, workspace_root)
}

#[wasm_bindgen(js_name = formatRelativeTimeMs)]
pub fn wasm_format_relative_time_ms(epoch_ms: f64, now_ms: f64) -> String {
    if !epoch_ms.is_finite() || !now_ms.is_finite() {
        return String::new();
    }
    format_relative_time_ms(epoch_ms as i64, now_ms as i64)
}

#[wasm_bindgen(js_name = formatRelativeIso)]
pub fn wasm_format_relative_iso(iso_ts: &str, now_ms: f64) -> String {
    if !now_ms.is_finite() {
        return String::new();
    }
    format_relative_iso(iso_ts, now_ms as i64)
}

#[wasm_bindgen(js_name = formatTokens)]
pub fn wasm_format_tokens(tokens: f64) -> String {
    if !tokens.is_finite() || tokens <= 0.0 {
        return "0".to_string();
    }
    format_tokens(tokens.round() as i64)
}

#[wasm_bindgen(js_name = formatDurationSeconds)]
pub fn wasm_format_duration_seconds(ms: Option<f64>, live: bool) -> Option<String> {
    let parsed = ms.and_then(|v| v.is_finite().then_some(v as i64));
    format_duration_seconds(parsed, live)
}

#[wasm_bindgen(js_name = formatUsd)]
pub fn wasm_format_usd(amount: f64) -> String {
    format_usd(amount)
}

#[wasm_bindgen(js_name = formatBudgetResetDate)]
pub fn wasm_format_budget_reset_date(month_start: &str) -> String {
    format_budget_reset_date(month_start)
}

#[wasm_bindgen(js_name = approvalOptionsForCommand)]
pub fn wasm_approval_options_for_command(workspace_name: &str) -> Result<JsValue, JsValue> {
    to_js(&approval_options_for_command(workspace_name))
}

#[wasm_bindgen(js_name = classifyAttachmentModality)]
pub fn wasm_classify_attachment_modality(
    name: &str,
    mime: Option<String>,
) -> Result<JsValue, JsValue> {
    to_js(&client_classify_attachment_modality(name, mime))
}

#[wasm_bindgen(js_name = validateAttachments)]
pub fn wasm_validate_attachments(
    existing_paths: JsValue,
    existing_total_bytes: f64,
    candidates: JsValue,
    limits: JsValue,
    modalities: JsValue,
) -> Result<JsValue, JsValue> {
    let existing: Vec<String> = parse_js(existing_paths)?;
    let parsed_candidates: Vec<ClientAttachmentCandidate> = parse_js(candidates)?;
    let parsed_limits: ClientLimitsDto = parse_js(limits)?;
    let parsed_modalities: ModelModalitiesDto = parse_js(modalities)?;
    let res = validate_attachments(
        existing,
        if existing_total_bytes.is_finite() {
            existing_total_bytes as i64
        } else {
            0
        },
        parsed_candidates,
        parsed_limits,
        parsed_modalities,
    );
    to_js(&res)
}

#[wasm_bindgen(js_name = searchFileNames)]
pub fn wasm_search_file_names(
    paths: JsValue,
    query: &str,
    limit: u32,
) -> Result<JsValue, JsValue> {
    let parsed_paths: Vec<String> = parse_js(paths)?;
    to_js(&search_file_names(&parsed_paths, query, limit))
}

#[wasm_bindgen(js_name = mergeFilesAndContent)]
pub fn wasm_merge_files_and_content(
    needle: &str,
    file_paths: JsValue,
    content_matches: JsValue,
    content_truncated: bool,
) -> Result<JsValue, JsValue> {
    let parsed_paths: Vec<String> = parse_js(file_paths)?;
    let parsed_matches: Vec<FileSearchMatchDto> = parse_js(content_matches)?;
    to_js(&merge_files_and_content(
        needle,
        parsed_paths,
        parsed_matches,
        content_truncated,
    ))
}

#[wasm_bindgen(js_name = projectTimelineRows)]
pub fn wasm_project_timeline_rows(
    blocks: JsValue,
    active_run_id: Option<String>,
) -> Result<JsValue, JsValue> {
    let parsed_blocks: Vec<TimelineBlockDto> = parse_js(blocks)?;
    to_js(&client_project_timeline_rows(parsed_blocks, active_run_id))
}

#[wasm_bindgen(js_name = WasmWorkspaceFileIndex)]
pub struct WasmWorkspaceFileIndex {
    inner: WorkspaceFileIndex,
}

#[wasm_bindgen(js_class = WasmWorkspaceFileIndex)]
impl WasmWorkspaceFileIndex {
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new() -> Self {
        Self {
            inner: WorkspaceFileIndex::new(),
        }
    }

    #[wasm_bindgen(js_name = replaceEntries)]
    pub fn replace_entries(&self, entries: JsValue) -> Result<(), JsValue> {
        let parsed: Vec<DirEntryDto> = parse_js(entries)?;
        self.inner.replace_entries(parsed);
        Ok(())
    }

    #[wasm_bindgen(js_name = applyChangedPaths)]
    pub fn apply_changed_paths(&self, paths: JsValue) -> Result<(), JsValue> {
        let parsed: Vec<String> = parse_js(paths)?;
        self.inner.apply_changed_paths(parsed);
        Ok(())
    }

    #[wasm_bindgen(js_name = allFilePaths)]
    pub fn all_file_paths(&self) -> Result<JsValue, JsValue> {
        to_js(&self.inner.all_file_paths())
    }

    #[wasm_bindgen(js_name = allEntries)]
    pub fn all_entries(&self) -> Result<JsValue, JsValue> {
        to_js(&self.inner.all_entries())
    }

    #[wasm_bindgen(js_name = searchNames)]
    pub fn search_names(&self, query: &str, limit: u32) -> Result<JsValue, JsValue> {
        to_js(&self.inner.search_names(query, limit))
    }

    #[wasm_bindgen(js_name = mergeSearch)]
    pub fn merge_search(
        &self,
        needle: &str,
        content_matches: JsValue,
        content_truncated: bool,
    ) -> Result<JsValue, JsValue> {
        let parsed_matches: Vec<FileSearchMatchDto> = parse_js(content_matches)?;
        to_js(&self.inner.merge_search(needle, parsed_matches, content_truncated))
    }
}

impl Default for WasmWorkspaceFileIndex {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen(js_name = WasmTimelineEngine)]
pub struct WasmTimelineEngine {
    inner: TimelineEngine,
}

#[wasm_bindgen(js_class = WasmTimelineEngine)]
impl WasmTimelineEngine {
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new() -> Self {
        Self {
            inner: TimelineEngine::new(),
        }
    }

    #[wasm_bindgen(js_name = loadSnapshot)]
    pub fn load_snapshot(&self, snapshot: JsValue) -> Result<(), JsValue> {
        let parsed: ThreadSnapshotResponseDto = parse_js(snapshot)?;
        self.inner.load_snapshot(parsed);
        Ok(())
    }

    #[wasm_bindgen]
    pub fn clear(&self) {
        self.inner.clear();
    }

    #[wasm_bindgen(js_name = appendOptimisticRun)]
    pub fn append_optimistic_run(
        &self,
        run: JsValue,
        user_block: JsValue,
    ) -> Result<(), JsValue> {
        let parsed_run: RunInfoDto = parse_js(run)?;
        let parsed_block: TimelineBlockDto = parse_js(user_block)?;
        self.inner.append_optimistic_run(parsed_run, parsed_block);
        Ok(())
    }

    #[wasm_bindgen(js_name = applyEvent)]
    pub fn apply_event(&self, event: JsValue) -> Result<bool, JsValue> {
        let parsed: UserEventDto = parse_js(event)?;
        Ok(self.inner.apply_event(parsed))
    }

    #[wasm_bindgen]
    pub fn blocks(&self) -> Result<JsValue, JsValue> {
        to_js(&self.inner.blocks())
    }

    #[wasm_bindgen(js_name = activeRun)]
    pub fn active_run(&self) -> Result<JsValue, JsValue> {
        to_js(&self.inner.active_run())
    }

    #[wasm_bindgen(js_name = pendingInteractions)]
    pub fn pending_interactions(&self) -> Result<JsValue, JsValue> {
        to_js(&self.inner.pending_interactions())
    }

    #[wasm_bindgen(js_name = taskStatus)]
    pub fn task_status(&self) -> Result<JsValue, JsValue> {
        to_js(&self.inner.task_status())
    }

    #[wasm_bindgen]
    pub fn rows(&self) -> Result<JsValue, JsValue> {
        to_js(&self.inner.rows())
    }
}

impl Default for WasmTimelineEngine {
    fn default() -> Self {
        Self::new()
    }
}
