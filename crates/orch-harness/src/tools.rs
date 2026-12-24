use std::collections::HashMap;
use std::future::Future;

use orch_exec::{ExecBackend, FileEditSpec, ViewFileResult};
use orch_protocol::{
    ComposioExecuteResponseDto, ComposioMetaToolsResponseDto, OrchError, OrchResult, TaskStepDto,
    TaskStepStatus, ThreadStatusDto, WebSearchArgsDto, WebSearchResponseDto,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};

pub trait HarnessGatewayClient: Send + Sync {
    fn web_search(
        &self,
        args: WebSearchArgsDto,
    ) -> impl Future<Output = OrchResult<WebSearchResponseDto>> + Send;

    fn get_composio_meta_tools(
        &self,
        user_id: &str,
    ) -> impl Future<Output = OrchResult<ComposioMetaToolsResponseDto>> + Send;

    fn execute_composio_meta_tool(
        &self,
        user_id: &str,
        session_id: &str,
        tool_name: &str,
        arguments: Map<String, Value>,
    ) -> impl Future<Output = OrchResult<ComposioExecuteResponseDto>> + Send;

    fn list_connected_toolkits(
        &self,
        user_id: &str,
    ) -> impl Future<Output = OrchResult<Vec<String>>> + Send;
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewFileArgs {
    pub path: String,
    #[serde(default)]
    pub start_line: Option<usize>,
    #[serde(default)]
    pub end_line: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub struct WriteFileArgs {
    pub path: String,
    pub content: String,
}

#[derive(Debug, Deserialize)]
pub struct ReplaceFileContentArgs {
    pub path: String,
    pub target: String,
    pub replacement: String,
}

#[derive(Debug, Deserialize)]
pub struct MultiReplaceFileContentArgs {
    pub path: String,
    pub edits: Vec<FileEditSpec>,
}

#[derive(Debug, Deserialize)]
pub struct ListDirArgs {
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub depth: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub struct RunCommandArgs {
    pub command: String,
    #[serde(default)]
    pub cwd: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandStatusArgs {
    pub command_id: String,
    #[serde(default)]
    pub wait_secs: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendCommandInputArgs {
    pub command_id: String,
    pub input: String,
    #[serde(default)]
    pub eof: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KillCommandArgs {
    pub command_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AskUserArgs {
    pub question: String,
    #[serde(default)]
    pub options: Option<Vec<String>>,
    #[serde(default)]
    pub allow_free_text: Option<bool>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdateStatusAction {
    Set,
    Add,
    Update,
    Remove,
    Clear,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatusArgs {
    pub action: UpdateStatusAction,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub steps: Option<Vec<TaskStepDto>>,
    #[serde(default)]
    pub step_id: Option<String>,
    #[serde(default)]
    pub step_ids: Option<Vec<String>>,
    #[serde(default)]
    pub step_title: Option<String>,
    #[serde(default)]
    pub step_status: Option<TaskStepStatus>,
}

pub fn apply_status_update(
    current: Option<&ThreadStatusDto>,
    params: UpdateStatusArgs,
) -> OrchResult<Option<ThreadStatusDto>> {
    match params.action {
        UpdateStatusAction::Clear => Ok(None),
        UpdateStatusAction::Set => {
            let steps = params.steps.unwrap_or_default();
            if steps.is_empty() {
                return Ok(None);
            }
            let mut deduped: Vec<TaskStepDto> = Vec::with_capacity(steps.len());
            for s in steps {
                if let Some(existing) = deduped.iter_mut().find(|e| e.id == s.id) {
                    *existing = s;
                } else {
                    deduped.push(s);
                }
            }
            Ok(Some(ThreadStatusDto {
                title: params.title,
                steps: deduped,
            }))
        }
        UpdateStatusAction::Add => {
            let mut incoming = params.steps.unwrap_or_default();
            if let (Some(step_id), Some(step_title)) = (params.step_id, params.step_title) {
                incoming.push(TaskStepDto {
                    id: step_id,
                    title: step_title,
                    status: params.step_status.unwrap_or(TaskStepStatus::Pending),
                });
            }
            if incoming.is_empty() {
                return Err(OrchError::bad_request(
                    "'add' requires steps (or stepId and stepTitle).",
                ));
            }
            let mut next_steps = current.map(|c| c.steps.clone()).unwrap_or_default();
            for item in incoming {
                if let Some(existing) = next_steps.iter_mut().find(|s| s.id == item.id) {
                    *existing = item;
                } else {
                    next_steps.push(item);
                }
            }
            Ok(Some(ThreadStatusDto {
                title: params.title.or_else(|| current.and_then(|c| c.title.clone())),
                steps: next_steps,
            }))
        }
        UpdateStatusAction::Update => {
            let Some(curr) = current else {
                return Err(OrchError::bad_request(
                    "No active status to update. Use action 'set' or 'add' first.",
                ));
            };
            let mut next_steps = curr.steps.clone();
            let mut touched = false;

            if let Some(step_id) = params.step_id {
                let Some(existing) = next_steps.iter_mut().find(|s| s.id == step_id) else {
                    return Err(OrchError::bad_request(format!("Step not found: {step_id}")));
                };
                if let Some(t) = params.step_title {
                    existing.title = t;
                }
                if let Some(st) = params.step_status {
                    existing.status = st;
                }
                touched = true;
            }
            if let Some(patches) = params.steps {
                for patch in patches {
                    let Some(existing) = next_steps.iter_mut().find(|s| s.id == patch.id) else {
                        return Err(OrchError::bad_request(format!(
                            "Step not found: {}",
                            patch.id
                        )));
                    };
                    *existing = patch;
                    touched = true;
                }
            }
            if !touched && params.title.is_none() {
                return Err(OrchError::bad_request(
                    "'update' requires stepId, steps, or title.",
                ));
            }
            Ok(Some(ThreadStatusDto {
                title: params.title.or_else(|| curr.title.clone()),
                steps: next_steps,
            }))
        }
        UpdateStatusAction::Remove => {
            let Some(curr) = current else {
                return Ok(None);
            };
            let mut ids_to_remove = params.step_ids.unwrap_or_default();
            if let Some(sid) = params.step_id {
                ids_to_remove.push(sid);
            }
            if ids_to_remove.is_empty() {
                return Err(OrchError::bad_request(
                    "'remove' requires stepId or stepIds.",
                ));
            }
            let next_steps: Vec<TaskStepDto> = curr
                .steps
                .iter()
                .filter(|s| !ids_to_remove.contains(&s.id))
                .cloned()
                .collect();
            if next_steps.is_empty() {
                return Ok(None);
            }
            Ok(Some(ThreadStatusDto {
                title: params.title.or_else(|| curr.title.clone()),
                steps: next_steps,
            }))
        }
    }
}

fn fn_tool(name: &str, description: &str, parameters: Value) -> Value {
    json!({
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": parameters,
        }
    })
}

#[must_use]
pub fn build_core_tool_definitions() -> Vec<Value> {
    vec![
        fn_tool(
            "view_file",
            "Inspect a workspace file. Returns line-numbered text (with optional startLine/endLine) or multimodal image content for vision models.",
            json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Relative file path inside the workspace." },
                    "startLine": { "type": "integer", "minimum": 1, "description": "1-based start line for text files." },
                    "endLine": { "type": "integer", "minimum": 1, "description": "1-based inclusive end line for text files." }
                },
                "required": ["path"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "write_file",
            "Create a new file or overwrite an existing file in the workspace.",
            json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Relative file path to create or overwrite." },
                    "content": { "type": "string", "description": "Full file text contents." }
                },
                "required": ["path", "content"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "replace_file_content",
            "Replace one exact unique substring inside a workspace file.",
            json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Relative file path to edit." },
                    "target": { "type": "string", "description": "Exact unique substring in the file to replace." },
                    "replacement": { "type": "string", "description": "Replacement text." }
                },
                "required": ["path", "target", "replacement"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "multi_replace_file_content",
            "Atomically apply multiple non-overlapping exact replacements in a workspace file.",
            json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Relative file path to edit." },
                    "edits": {
                        "type": "array",
                        "minItems": 1,
                        "description": "Non-overlapping exact replacements.",
                        "items": {
                            "type": "object",
                            "properties": {
                                "target": { "type": "string", "description": "Exact unique substring to replace." },
                                "replacement": { "type": "string", "description": "Replacement text." }
                            },
                            "required": ["target", "replacement"],
                            "additionalProperties": false
                        }
                    }
                },
                "required": ["path", "edits"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "list_dir",
            "List files and subdirectories inside the workspace.",
            json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Directory path relative to workspace root (default '.')." },
                    "depth": { "type": "integer", "minimum": 1, "maximum": 8, "description": "Max directory traversal depth." }
                },
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "run_command",
            "Execute a shell command in the workspace (also use for code search via rg/grep/find). Waits up to 30 seconds in foreground, then detaches and returns a commandId.",
            json!({
                "type": "object",
                "properties": {
                    "command": { "type": "string", "minLength": 1, "description": "Shell command to run inside the workspace." },
                    "cwd": { "type": "string", "description": "Optional relative working directory." }
                },
                "required": ["command"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "command_status",
            "Check output and exit status of a detached background command.",
            json!({
                "type": "object",
                "properties": {
                    "commandId": { "type": "string", "minLength": 1, "description": "Command ID returned by detached run_command." },
                    "waitSecs": { "type": "integer", "minimum": 0, "maximum": 30, "description": "Optional seconds to wait for completion (0-30)." }
                },
                "required": ["commandId"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "send_command_input",
            "Send stdin text (or EOF) to a running background command.",
            json!({
                "type": "object",
                "properties": {
                    "commandId": { "type": "string", "minLength": 1, "description": "Running background command ID." },
                    "input": { "type": "string", "description": "Text to write to stdin (include '\\n' if pressing Enter)." },
                    "eof": { "type": "boolean", "description": "Close stdin after writing when true." }
                },
                "required": ["commandId", "input"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "kill_command",
            "Terminate a running background command.",
            json!({
                "type": "object",
                "properties": {
                    "commandId": { "type": "string", "minLength": 1, "description": "Running background command ID to terminate." }
                },
                "required": ["commandId"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "web_search",
            "Search the web via Tavily (basic search, up to 5 URLs).",
            json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string", "minLength": 1, "description": "Web search query." },
                    "topic": { "type": "string", "enum": ["general", "news", "finance"] },
                    "includeDomains": { "type": "array", "items": { "type": "string" } },
                    "excludeDomains": { "type": "array", "items": { "type": "string" } }
                },
                "required": ["query"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "ask_user",
            "Ask the user a clarifying question (optionally with quick-reply options) and pause until they respond.",
            json!({
                "type": "object",
                "properties": {
                    "question": { "type": "string", "minLength": 1, "description": "Clear question to ask the user." },
                    "options": { "type": "array", "maxItems": 4, "items": { "type": "string", "minLength": 1 }, "description": "Optional short quick-reply options (up to 4)." },
                    "allowFreeText": { "type": "boolean", "description": "Whether the user can type a custom reply (default true)." }
                },
                "required": ["question"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "update_status",
            "Manage the live task steps status docked to the user's input bar. Use a single tool to set, add, update, remove, or clear status.",
            json!({
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["set", "add", "update", "remove", "clear"],
                        "description": "Status operation: 'set' replaces all steps; 'add' appends steps; 'update' modifies step(s) or title; 'remove' deletes step(s) by id; 'clear' removes the status dock."
                    },
                    "title": { "type": "string", "minLength": 1, "description": "Optional overall task title." },
                    "steps": {
                        "type": "array",
                        "description": "Steps for 'set', 'add', or batch 'update'.",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": { "type": "string", "minLength": 1 },
                                "title": { "type": "string", "minLength": 1 },
                                "status": { "type": "string", "enum": ["pending", "in_progress", "completed", "failed"] }
                            },
                            "required": ["id", "title", "status"],
                            "additionalProperties": false
                        }
                    },
                    "stepId": { "type": "string", "minLength": 1, "description": "Target step id for 'update' or 'remove'." },
                    "stepIds": { "type": "array", "items": { "type": "string", "minLength": 1 }, "description": "Target step ids for batch 'remove'." },
                    "stepTitle": { "type": "string", "minLength": 1, "description": "New step title for 'update'." },
                    "stepStatus": { "type": "string", "enum": ["pending", "in_progress", "completed", "failed"], "description": "New step status for 'update'." }
                },
                "required": ["action"],
                "additionalProperties": false
            }),
        ),
    ]
}

#[must_use]
pub fn normalize_composio_tools_for_openai(raw_tools: &[Map<String, Value>]) -> Vec<Value> {
    let mut out = Vec::new();
    for t in raw_tools {
        if t.get("type").and_then(Value::as_str) == Some("function")
            && t.get("function").is_some_and(Value::is_object)
        {
            out.push(Value::Object(t.clone()));
            continue;
        }
        let name = t
            .get("slug")
            .or_else(|| t.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let Some(name) = name else { continue };
        let desc = t
            .get("description")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("Composio meta-tool {name}"));
        let params = t
            .get("parameters")
            .or_else(|| t.get("inputParameters"))
            .cloned()
            .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));
        out.push(fn_tool(name, &desc, params));
    }
    out
}

#[must_use]
pub fn parse_tool_call_arguments(
    raw_args: Option<&str>,
) -> (HashMap<String, Value>, Option<String>) {
    let Some(raw) = raw_args.map(str::trim).filter(|s| !s.is_empty()) else {
        return (HashMap::new(), None);
    };
    match serde_json::from_str::<Value>(raw) {
        Ok(Value::Object(map)) => (map.into_iter().collect(), None),
        Ok(_) => (
            HashMap::new(),
            Some("Tool arguments must be a JSON object.".to_string()),
        ),
        Err(err) => (
            HashMap::new(),
            Some(format!("Invalid tool JSON arguments: {err}")),
        ),
    }
}

pub struct ImageAttachment {
    pub path: String,
    pub mime: String,
    pub data_url: String,
}

pub fn append_multimodal_followup(followups: &mut Vec<Value>, image: Option<ImageAttachment>) {
    let Some(img) = image else { return };
    followups.push(json!({
        "type": "text",
        "text": format!("[Attached image from view_file: {}]", img.path),
    }));
    followups.push(json!({
        "type": "image_url",
        "image_url": { "url": img.data_url },
    }));
}

pub async fn execute_direct_execution_tool(
    exec: &ExecBackend,
    tool_name: &str,
    args: &HashMap<String, Value>,
    allow_vision: bool,
) -> OrchResult<(Value, Option<ImageAttachment>)> {
    let args_val = Value::Object(args.iter().map(|(k, v)| (k.clone(), v.clone())).collect());
    match tool_name {
        "view_file" => {
            let parsed: ViewFileArgs = serde_json::from_value(args_val)
                .map_err(|e| OrchError::bad_request(format!("Invalid view_file args: {e}")))?;
            let res = exec
                .view_file(&parsed.path, parsed.start_line, parsed.end_line, allow_vision)
                .await?;
            if let ViewFileResult::Image {
                path,
                mime,
                data_url,
                size_bytes,
            } = res
            {
                Ok((
                    json!({
                        "kind": "image",
                        "path": path,
                        "mime": mime,
                        "sizeBytes": size_bytes,
                        "note": "Image attached as multimodal user content immediately following this tool result."
                    }),
                    Some(ImageAttachment {
                        path,
                        mime,
                        data_url,
                    }),
                ))
            } else {
                Ok((
                    serde_json::to_value(res).unwrap_or(Value::Null),
                    None,
                ))
            }
        }
        "write_file" => {
            let parsed: WriteFileArgs = serde_json::from_value(args_val)
                .map_err(|e| OrchError::bad_request(format!("Invalid write_file args: {e}")))?;
            let res = exec.write_file(&parsed.path, &parsed.content).await?;
            Ok((json!({ "path": res.path, "bytes": res.bytes }), None))
        }
        "replace_file_content" => {
            let parsed: ReplaceFileContentArgs = serde_json::from_value(args_val)
                .map_err(|e| OrchError::bad_request(format!("Invalid replace_file_content args: {e}")))?;
            let path = exec
                .replace_file_content(&parsed.path, &parsed.target, &parsed.replacement)
                .await?;
            Ok((json!({ "path": path }), None))
        }
        "multi_replace_file_content" => {
            let parsed: MultiReplaceFileContentArgs = serde_json::from_value(args_val).map_err(|e| {
                OrchError::bad_request(format!("Invalid multi_replace_file_content args: {e}"))
            })?;
            let count = parsed.edits.len();
            let path = exec
                .multi_replace_file_content(&parsed.path, &parsed.edits)
                .await?;
            Ok((json!({ "path": path, "count": count }), None))
        }
        "list_dir" => {
            let parsed: ListDirArgs = serde_json::from_value(args_val)
                .map_err(|e| OrchError::bad_request(format!("Invalid list_dir args: {e}")))?;
            let res = exec.list_dir(parsed.path.as_deref(), parsed.depth).await?;
            Ok((
                json!({ "entries": res.entries, "truncated": res.truncated }),
                None,
            ))
        }
        "command_status" => {
            let parsed: CommandStatusArgs = serde_json::from_value(args_val)
                .map_err(|e| OrchError::bad_request(format!("Invalid command_status args: {e}")))?;
            let res = exec
                .get_command_status(&parsed.command_id, parsed.wait_secs.unwrap_or(0))
                .await?;
            Ok((
                serde_json::to_value(res).unwrap_or(Value::Null),
                None,
            ))
        }
        "send_command_input" => {
            let parsed: SendCommandInputArgs = serde_json::from_value(args_val).map_err(|e| {
                OrchError::bad_request(format!("Invalid send_command_input args: {e}"))
            })?;
            exec.send_command_input(&parsed.command_id, &parsed.input, parsed.eof.unwrap_or(false))
                .await?;
            Ok((json!({ "ok": true }), None))
        }
        "kill_command" => {
            let parsed: KillCommandArgs = serde_json::from_value(args_val)
                .map_err(|e| OrchError::bad_request(format!("Invalid kill_command args: {e}")))?;
            exec.kill_command(&parsed.command_id).await?;
            Ok((json!({ "ok": true }), None))
        }
        _ => Err(OrchError::bad_request(format!(
            "Unsupported direct execution tool: {tool_name}"
        ))),
    }
}
