use std::future::Future;

use orch_exec::{ExecBackend, FileEditSpec, ViewFileResult, format_dir_listing};
use orch_protocol::{
    ComposioExecuteResponseDto, ComposioMetaToolsResponseDto, MAX_TOOL_DIR_ENTRIES, OrchError,
    OrchResult, TaskStepDto, TaskStepStatus, ThreadStatusDto, WebSearchArgsDto, WebSearchResponseDto,
};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};

const DEFAULT_LIST_DEPTH: usize = 2;
const MAX_LIST_DEPTH: usize = 4;

/// Cloud services the agent calls through the gateway (directly on the cloud, proxied on desktop).
pub trait HarnessGatewayClient: Send + Sync + 'static {
    fn web_search(
        &self,
        args: WebSearchArgsDto,
    ) -> impl Future<Output = OrchResult<WebSearchResponseDto>> + Send;

    /// Composio Tool Router session for the user, its meta-tools and connected toolkits.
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
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ViewFileArgs {
    pub path: String,
    #[serde(default)]
    pub start_line: Option<usize>,
    #[serde(default)]
    pub end_line: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WriteFileArgs {
    pub path: String,
    pub content: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReplaceFileContentArgs {
    pub path: String,
    pub target: String,
    pub replacement: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MultiReplaceFileContentArgs {
    pub path: String,
    pub edits: Vec<FileEditSpec>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ListDirArgs {
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub depth: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SearchArgs {
    pub query: String,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub regex: bool,
    #[serde(default)]
    pub glob: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RunCommandArgs {
    pub command: String,
    #[serde(default)]
    pub cwd: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CommandStatusArgs {
    pub command_id: String,
    #[serde(default)]
    pub wait_secs: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SendCommandInputArgs {
    pub command_id: String,
    pub input: String,
    #[serde(default)]
    pub eof: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct KillCommandArgs {
    pub command_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AskUserArgs {
    pub question: String,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default = "default_true")]
    pub allow_free_text: bool,
}

const fn default_true() -> bool {
    true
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
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateStatusArgs {
    pub action: UpdateStatusAction,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub steps: Vec<TaskStepDto>,
    #[serde(default)]
    pub step_id: Option<String>,
    #[serde(default)]
    pub step_ids: Vec<String>,
    #[serde(default)]
    pub step_title: Option<String>,
    #[serde(default)]
    pub step_status: Option<TaskStepStatus>,
}

/// Parses tool arguments into their typed form, reporting schema errors to the model.
pub fn parse_args<T: DeserializeOwned>(tool: &str, args: &Map<String, Value>) -> OrchResult<T> {
    serde_json::from_value(Value::Object(args.clone()))
        .map_err(|e| OrchError::bad_request(format!("Invalid {tool} arguments: {e}")))
}

fn upsert_steps(steps: &mut Vec<TaskStepDto>, incoming: Vec<TaskStepDto>) {
    for step in incoming {
        match steps.iter_mut().find(|s| s.id == step.id) {
            Some(existing) => *existing = step,
            None => steps.push(step),
        }
    }
}

pub fn apply_status_update(
    current: Option<&ThreadStatusDto>,
    params: UpdateStatusArgs,
) -> OrchResult<Option<ThreadStatusDto>> {
    let current_title = || current.and_then(|c| c.title.clone());
    match params.action {
        UpdateStatusAction::Clear => Ok(None),
        UpdateStatusAction::Set => {
            if params.steps.is_empty() {
                return Err(OrchError::bad_request(
                    "'set' requires steps; use 'clear' to remove the status.",
                ));
            }
            let mut steps = Vec::with_capacity(params.steps.len());
            upsert_steps(&mut steps, params.steps);
            Ok(Some(ThreadStatusDto {
                title: params.title,
                steps,
            }))
        }
        UpdateStatusAction::Add => {
            let mut incoming = params.steps;
            if let (Some(id), Some(title)) = (params.step_id, params.step_title) {
                incoming.push(TaskStepDto {
                    id,
                    title,
                    status: params.step_status.unwrap_or(TaskStepStatus::Pending),
                });
            }
            if incoming.is_empty() {
                return Err(OrchError::bad_request(
                    "'add' requires steps (or stepId and stepTitle).",
                ));
            }
            let mut steps = current.map(|c| c.steps.clone()).unwrap_or_default();
            upsert_steps(&mut steps, incoming);
            Ok(Some(ThreadStatusDto {
                title: params.title.or_else(current_title),
                steps,
            }))
        }
        UpdateStatusAction::Update => {
            let Some(curr) = current else {
                return Err(OrchError::bad_request(
                    "No active status to update. Use action 'set' or 'add' first.",
                ));
            };
            if params.step_id.is_none() && params.steps.is_empty() && params.title.is_none() {
                return Err(OrchError::bad_request(
                    "'update' requires stepId, steps, or title.",
                ));
            }
            let mut steps = curr.steps.clone();
            if let Some(step_id) = params.step_id {
                let existing = steps
                    .iter_mut()
                    .find(|s| s.id == step_id)
                    .ok_or_else(|| OrchError::bad_request(format!("Step not found: {step_id}")))?;
                if let Some(t) = params.step_title {
                    existing.title = t;
                }
                if let Some(st) = params.step_status {
                    existing.status = st;
                }
            }
            for patch in params.steps {
                let existing = steps
                    .iter_mut()
                    .find(|s| s.id == patch.id)
                    .ok_or_else(|| OrchError::bad_request(format!("Step not found: {}", patch.id)))?;
                *existing = patch;
            }
            Ok(Some(ThreadStatusDto {
                title: params.title.or_else(|| curr.title.clone()),
                steps,
            }))
        }
        UpdateStatusAction::Remove => {
            let Some(curr) = current else {
                return Ok(None);
            };
            let mut ids = params.step_ids;
            ids.extend(params.step_id);
            if ids.is_empty() {
                return Err(OrchError::bad_request("'remove' requires stepId or stepIds."));
            }
            let steps: Vec<TaskStepDto> = curr
                .steps
                .iter()
                .filter(|s| !ids.contains(&s.id))
                .cloned()
                .collect();
            Ok((!steps.is_empty()).then(|| ThreadStatusDto {
                title: params.title.or_else(|| curr.title.clone()),
                steps,
            }))
        }
    }
}

fn fn_tool(name: &str, description: &str, parameters: Value) -> Value {
    json!({
        "type": "function",
        "function": { "name": name, "description": description, "parameters": parameters }
    })
}

#[must_use]
pub fn build_core_tool_definitions() -> Vec<Value> {
    let step_status = json!({ "type": "string", "enum": ["pending", "in_progress", "completed", "failed"] });
    vec![
        fn_tool(
            "view_file",
            "Read a workspace file. Returns line-numbered text (optionally a startLine/endLine range) or, for images, attaches the image for vision models.",
            json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "File path relative to the workspace root." },
                    "startLine": { "type": "integer", "minimum": 1, "description": "1-based first line." },
                    "endLine": { "type": "integer", "minimum": 1, "description": "1-based last line (inclusive)." }
                },
                "required": ["path"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "write_file",
            "Create a file or overwrite it with the given content.",
            json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "File path relative to the workspace root." },
                    "content": { "type": "string", "description": "Complete file contents." }
                },
                "required": ["path", "content"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "replace_file_content",
            "Replace one exact, unique substring of a file.",
            json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "File path relative to the workspace root." },
                    "target": { "type": "string", "description": "Exact text to replace; must occur exactly once." },
                    "replacement": { "type": "string", "description": "Replacement text." }
                },
                "required": ["path", "target", "replacement"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "multi_replace_file_content",
            "Apply several non-overlapping exact replacements to one file atomically.",
            json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "File path relative to the workspace root." },
                    "edits": {
                        "type": "array",
                        "minItems": 1,
                        "items": {
                            "type": "object",
                            "properties": {
                                "target": { "type": "string", "description": "Exact text to replace; must occur exactly once." },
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
            "List files and directories (respects .gitignore, skips build and dependency folders).",
            json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Directory relative to the workspace root (default '.')." },
                    "depth": { "type": "integer", "minimum": 1, "maximum": MAX_LIST_DEPTH, "description": "Traversal depth (default 2)." }
                },
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "search",
            "Search file contents in the workspace (case-insensitive, up to 10 matches per file). Read-only, no approval needed.",
            json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string", "minLength": 1, "description": "Text to find, or a regular expression when regex is true." },
                    "path": { "type": "string", "description": "Directory to search, relative to the workspace root (default '.')." },
                    "regex": { "type": "boolean", "description": "Treat query as a regular expression." },
                    "glob": { "type": "string", "description": "Only search files matching this glob, e.g. '*.rs'." }
                },
                "required": ["query"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "run_command",
            "Run a shell command in the workspace after user approval. Waits up to 30 seconds, then detaches and returns a commandId for command_status.",
            json!({
                "type": "object",
                "properties": {
                    "command": { "type": "string", "minLength": 1, "description": "Shell command to run." },
                    "cwd": { "type": "string", "description": "Working directory relative to the workspace root." }
                },
                "required": ["command"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "command_status",
            "Get output and exit status of a detached command.",
            json!({
                "type": "object",
                "properties": {
                    "commandId": { "type": "string", "minLength": 1 },
                    "waitSecs": { "type": "integer", "minimum": 0, "maximum": 30, "description": "Seconds to wait for completion." }
                },
                "required": ["commandId"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "send_command_input",
            "Write to the stdin of a running detached command, optionally closing it.",
            json!({
                "type": "object",
                "properties": {
                    "commandId": { "type": "string", "minLength": 1 },
                    "input": { "type": "string", "description": "Text to write; include '\\n' to press Enter." },
                    "eof": { "type": "boolean", "description": "Close stdin after writing." }
                },
                "required": ["commandId", "input"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "kill_command",
            "Terminate a running detached command.",
            json!({
                "type": "object",
                "properties": { "commandId": { "type": "string", "minLength": 1 } },
                "required": ["commandId"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "web_search",
            "Search the web (up to 5 results).",
            json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string", "minLength": 1 },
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
            "Ask the user a clarifying question and wait for the answer.",
            json!({
                "type": "object",
                "properties": {
                    "question": { "type": "string", "minLength": 1 },
                    "options": { "type": "array", "maxItems": 4, "items": { "type": "string", "minLength": 1 }, "description": "Quick-reply options." },
                    "allowFreeText": { "type": "boolean", "description": "Allow a typed answer besides the options (default true)." }
                },
                "required": ["question"],
                "additionalProperties": false
            }),
        ),
        fn_tool(
            "update_status",
            "Maintain the task checklist shown above the user's input. 'set' replaces all steps, 'add' appends, 'update' edits steps or the title, 'remove' deletes steps, 'clear' hides it.",
            json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["set", "add", "update", "remove", "clear"] },
                    "title": { "type": "string", "minLength": 1 },
                    "steps": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": { "type": "string", "minLength": 1 },
                                "title": { "type": "string", "minLength": 1 },
                                "status": step_status
                            },
                            "required": ["id", "title", "status"],
                            "additionalProperties": false
                        }
                    },
                    "stepId": { "type": "string", "minLength": 1 },
                    "stepIds": { "type": "array", "items": { "type": "string", "minLength": 1 } },
                    "stepTitle": { "type": "string", "minLength": 1 },
                    "stepStatus": step_status
                },
                "required": ["action"],
                "additionalProperties": false
            }),
        ),
    ]
}

/// Converts Composio meta-tools to OpenAI function tools; returns (definitions, names).
#[must_use]
pub fn normalize_composio_tools(raw_tools: &[Map<String, Value>]) -> Vec<(String, Value)> {
    raw_tools
        .iter()
        .filter_map(|t| {
            if t.get("type").and_then(Value::as_str) == Some("function")
                && let Some(name) = t.get("function").and_then(|f| f.get("name")).and_then(Value::as_str)
            {
                return Some((name.to_string(), Value::Object(t.clone())));
            }
            let name = t
                .get("slug")
                .or_else(|| t.get("name"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())?;
            let description = t
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or(name);
            let params = t
                .get("parameters")
                .or_else(|| t.get("inputParameters"))
                .cloned()
                .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));
            Some((name.to_string(), fn_tool(name, description, params)))
        })
        .collect()
}

/// Parses a tool call's JSON arguments; the model must send a JSON object.
pub fn parse_tool_call_arguments(raw: &str) -> OrchResult<Map<String, Value>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(Map::new());
    }
    match serde_json::from_str::<Value>(trimmed) {
        Ok(Value::Object(map)) => Ok(map),
        Ok(_) => Err(OrchError::bad_request("Tool arguments must be a JSON object.")),
        Err(err) => Err(OrchError::bad_request(format!("Invalid tool JSON arguments: {err}"))),
    }
}

pub struct ImageAttachment {
    pub path: String,
    pub data_url: String,
}

/// Runs a workspace tool. Returns the tool result content and an optional image for vision models.
pub async fn execute_workspace_tool(
    exec: &ExecBackend,
    tool_name: &str,
    args: &Map<String, Value>,
    allow_vision: bool,
) -> OrchResult<(Value, Option<ImageAttachment>)> {
    match tool_name {
        "view_file" => {
            let a: ViewFileArgs = parse_args(tool_name, args)?;
            let res = exec
                .view_file(&a.path, a.start_line, a.end_line, allow_vision)
                .await?;
            let image = match &res {
                ViewFileResult::Image { path, data_url, .. } => Some(ImageAttachment {
                    path: path.clone(),
                    data_url: data_url.clone(),
                }),
                _ => None,
            };
            Ok((serialize(&res)?, image))
        }
        "write_file" => {
            let a: WriteFileArgs = parse_args(tool_name, args)?;
            let res = exec.write_file(&a.path, &a.content).await?;
            Ok((json!({ "path": res.path, "bytes": res.bytes }), None))
        }
        "replace_file_content" => {
            let a: ReplaceFileContentArgs = parse_args(tool_name, args)?;
            let path = exec
                .replace_file_content(&a.path, &a.target, &a.replacement)
                .await?;
            Ok((json!({ "path": path }), None))
        }
        "multi_replace_file_content" => {
            let a: MultiReplaceFileContentArgs = parse_args(tool_name, args)?;
            let path = exec.multi_replace_file_content(&a.path, &a.edits).await?;
            Ok((json!({ "path": path, "edits": a.edits.len() }), None))
        }
        "list_dir" => {
            let a: ListDirArgs = parse_args(tool_name, args)?;
            let depth = a.depth.unwrap_or(DEFAULT_LIST_DEPTH).clamp(1, MAX_LIST_DEPTH);
            let res = exec
                .list_dir(a.path.as_deref(), depth, MAX_TOOL_DIR_ENTRIES)
                .await?;
            Ok((Value::String(format_dir_listing(&res.entries, res.truncated)), None))
        }
        "search" => {
            let a: SearchArgs = parse_args(tool_name, args)?;
            let res = exec
                .search(&a.query, a.path.as_deref(), a.regex, a.glob.as_deref())
                .await?;
            let mut out: String = res
                .matches
                .iter()
                .map(|m| {
                    format!(
                        "{}:{}: {}\n",
                        m.path,
                        m.line.unwrap_or(0),
                        m.text.as_deref().unwrap_or("")
                    )
                })
                .collect();
            if res.truncated {
                out.push_str("...[more matches omitted; narrow the query or path]\n");
            }
            if out.is_empty() {
                out.push_str("No matches.\n");
            }
            Ok((Value::String(out), None))
        }
        "command_status" => {
            let a: CommandStatusArgs = parse_args(tool_name, args)?;
            let res = exec.get_command_status(&a.command_id, a.wait_secs).await?;
            Ok((serialize(&res)?, None))
        }
        "send_command_input" => {
            let a: SendCommandInputArgs = parse_args(tool_name, args)?;
            exec.send_command_input(&a.command_id, &a.input, a.eof).await?;
            Ok((json!({ "ok": true }), None))
        }
        "kill_command" => {
            let a: KillCommandArgs = parse_args(tool_name, args)?;
            exec.kill_command(&a.command_id).await?;
            Ok((json!({ "ok": true }), None))
        }
        _ => Err(OrchError::bad_request(format!("Unknown tool: {tool_name}"))),
    }
}

pub fn serialize<T: serde::Serialize>(value: &T) -> OrchResult<Value> {
    serde_json::to_value(value)
        .map_err(|e| OrchError::internal(format!("Failed to serialize tool result: {e}")))
}
