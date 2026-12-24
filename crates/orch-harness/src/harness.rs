use std::collections::{HashMap, HashSet, VecDeque};
use std::future::Future;
use std::mem::DropGuard;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use chrono::{SecondsFormat, Utc};
use dashmap::{DashMap, DashSet};
use eventsource_stream::Eventsource;
use futures_util::StreamExt;
use orch_exec::ExecBackend;
use orch_protocol::{
    ApprovalDecision, AttachmentInputDto, COMPACTION_THRESHOLD_PCT, COMPACTION_THRESHOLD_RATIO,
    CompactionStatus, CreateThreadRequestDto, DEFAULT_MODEL_ID, DEFAULT_THINKING_LEVEL,
    DEFAULT_WORKSPACE_LABEL, InteractionDto, InteractionStatus, MAX_ATTACHMENT_COUNT, OrchError,
    OrchResult, RunInfoDto, RunStatus, SendPromptRequestDto, StartRunResponseDto,
    SteerRunRequestDto, ThreadSnapshotResponseDto, ThreadStatusDto,
    ThreadSummaryDto, TimelineBlockDto, ToolPolicyScope, UserEventDto, WebSearchArgsDto,
    WorkedItemDto, WorkedThoughtItemDto, WorkedToolCallItemDto, WorkedToolCallStatus,
    find_model_definition, infer_tool_display, is_valid_model_id,
};
use orch_storage::{
    CreateThreadInput, CreateToolPolicyInput, InteractionResolution, StorageBackend,
    StoredLlmMessage, StoredThreadRecord, ThreadPatch, UpsertWorkspaceInput, now_iso,
};
use serde_json::{Map, Value, json};
use tokio::sync::{Mutex as AsyncMutex, Notify, oneshot};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::events::UserEventHub;
use crate::tools::{
    AskUserArgs, HarnessGatewayClient, RunCommandArgs, UpdateStatusArgs, append_multimodal_followup,
    apply_status_update, build_core_tool_definitions, execute_direct_execution_tool,
    normalize_composio_tools_for_openai, parse_tool_call_arguments,
};
use crate::utility_ai::{
    LlmEndpointConfig, compact_messages_with_utility_model, generate_thread_title,
};

const CHECKPOINT_FLUSH_MS: u64 = 750;
const MAX_MAIN_STEPS: usize = 40;
const MAX_STEER_QUEUE: usize = 10;

const UNSAFE_PREFIX_COMMANDS: &[&str] = &[
    "node",
    "python",
    "python3",
    "ruby",
    "perl",
    "bash",
    "sh",
    "zsh",
    "pwsh",
    "powershell",
    "env",
    "eval",
    "exec",
    "xargs",
    "sudo",
    "curl",
    "wget",
    "npm",
    "pnpm",
    "yarn",
    "bun",
];

const BASE_SYSTEM_PROMPT: &str = "You are Orch, an expert AI software engineering assistant.\nWork carefully inside the active workspace, inspect relevant files before editing, use run_command (e.g. rg/grep/find) to search across files, verify changes with relevant commands when appropriate, use update_status when working on multi-step tasks (and clear it when finished or no longer needed), and communicate concisely.";

pub trait HarnessRuntimeHooks: Send + Sync + 'static {
    fn resolve_execution_driver(
        &self,
        user_id: &str,
        workspace_uri: &str,
    ) -> impl Future<Output = OrchResult<ExecBackend>> + Send;

    fn resolve_main_llm_endpoint(&self) -> impl Future<Output = OrchResult<LlmEndpointConfig>> + Send;

    fn resolve_utility_llm_endpoint(
        &self,
    ) -> impl Future<Output = OrchResult<LlmEndpointConfig>> + Send;

    fn check_budget_before_run(&self, _user_id: &str) -> impl Future<Output = OrchResult<()>> + Send {
        async { Ok(()) }
    }

    fn on_turn_usage(
        &self,
        _user_id: &str,
        _thread_id: &str,
        _prompt_tokens: i64,
        _completion_tokens: i64,
        _model_id: &str,
    ) -> impl Future<Output = ()> + Send {
        async {}
    }

    fn on_interaction_created(
        &self,
        _user_id: &str,
        _thread: &StoredThreadRecord,
        _interaction: &InteractionDto,
    ) -> impl Future<Output = ()> + Send {
        async {}
    }

    fn on_interaction_resolved(
        &self,
        _user_id: &str,
        _interaction: &InteractionDto,
    ) -> impl Future<Output = ()> + Send {
        async {}
    }

    fn on_run_finished(
        &self,
        _user_id: &str,
        _thread: &StoredThreadRecord,
        _run: &RunInfoDto,
    ) -> impl Future<Output = ()> + Send {
        async {}
    }

    fn on_status_updated(
        &self,
        _user_id: &str,
        _thread: &StoredThreadRecord,
        _status: Option<&ThreadStatusDto>,
    ) -> impl Future<Output = ()> + Send {
        async {}
    }

    fn on_error(&self, _message: &str, _context: &str) {}
}

#[derive(Debug, Clone)]
struct SteerItem {
    text: String,
    attachments: Vec<AttachmentInputDto>,
}

struct ActiveRunState {
    run: Mutex<RunInfoDto>,
    user_id: String,
    thread_id: String,
    workspace_uri: String,
    cancel_token: CancellationToken,
    steer_queue: Mutex<VecDeque<SteerItem>>,
    live_blocks: DashMap<String, TimelineBlockDto>,
    interaction_waiters: Mutex<HashMap<String, oneshot::Sender<OrchResult<InteractionResolution>>>>,
    last_flush_at: Mutex<Option<Instant>>,
    flush_lock: AsyncMutex<()>,
    closing: Mutex<bool>,
    finished_notify: Notify,
    finished_flag: Mutex<bool>,
}

impl ActiveRunState {
    fn is_closing(&self) -> bool {
        self.closing.lock().is_ok_and(|g| *g)
    }

    fn set_closing(&self) {
        if let Ok(mut g) = self.closing.lock() {
            *g = true;
        }
    }

    fn mark_done(&self) {
        if let Ok(mut g) = self.finished_flag.lock() {
            *g = true;
        }
        self.finished_notify.notify_waiters();
    }

    async fn wait_done(&self) {
        loop {
            if self.finished_flag.lock().is_ok_and(|g| *g) {
                return;
            }
            self.finished_notify.notified().await;
        }
    }
}

fn now_millis() -> i64 {
    Utc::now().timestamp_millis()
}

fn to_user_openai_message(
    text: &str,
    attachments: &[AttachmentInputDto],
    allow_vision: bool,
) -> Value {
    let image_atts: Vec<&AttachmentInputDto> = if allow_vision {
        attachments
            .iter()
            .filter(|a| a.mime.starts_with("image/") && a.data_url.starts_with("data:"))
            .collect()
    } else {
        Vec::new()
    };

    if image_atts.is_empty() {
        return json!({ "role": "user", "content": text });
    }

    let mut parts: Vec<Value> = Vec::with_capacity(image_atts.len() + 1);
    if !text.trim().is_empty() {
        parts.push(json!({ "type": "text", "text": text }));
    }
    for img in image_atts {
        parts.push(json!({
            "type": "image_url",
            "image_url": { "url": img.data_url }
        }));
    }
    json!({ "role": "user", "content": parts })
}

fn has_shell_meta(cmd: &str) -> bool {
    cmd.chars().any(|c| {
        matches!(
            c,
            ';' | '|' | '&' | '`' | '\n' | '\r' | '<' | '>' | '\\' | '$' | '(' | ')'
        )
    })
}

fn extract_command_prefix_pattern(command: &str) -> String {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return "*".to_string();
    }
    if has_shell_meta(trimmed) {
        return trimmed.to_string();
    }
    let tokens: Vec<&str> = trimmed.split_whitespace().collect();
    if tokens.is_empty() {
        return "*".to_string();
    }
    let bin = tokens[0].to_ascii_lowercase();
    if UNSAFE_PREFIX_COMMANDS.contains(&bin.as_str()) {
        return trimmed.to_string();
    }
    if tokens.len() == 1 {
        return tokens[0].to_string();
    }
    format!("{} {}*", tokens[0], tokens[1])
}

pub struct OrchHarness<H, G> {
    pub storage: StorageBackend,
    pub events: Arc<UserEventHub>,
    pub default_workspace_uri: String,
    pub hooks: H,
    pub gateway: G,
    http: reqwest::Client,
    active_runs: DashMap<String, Arc<ActiveRunState>>,
    active_run_by_thread: DashMap<String, Arc<ActiveRunState>>,
    starting_threads: DashSet<String>,
}

impl<H, G> OrchHarness<H, G>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
{
    pub fn new(
        storage: StorageBackend,
        events: Arc<UserEventHub>,
        default_workspace_uri: impl Into<String>,
        hooks: H,
        gateway: G,
    ) -> OrchResult<Self> {
        let http = reqwest::Client::builder()
            .pool_max_idle_per_host(32)
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| OrchError::internal(format!("Failed to build LLM HTTP client: {e}")))?;

        Ok(Self {
            storage,
            events,
            default_workspace_uri: default_workspace_uri.into(),
            hooks,
            gateway,
            http,
            active_runs: DashMap::new(),
            active_run_by_thread: DashMap::new(),
            starting_threads: DashSet::new(),
        })
    }

    pub async fn reconcile_stale_state(&self) -> OrchResult<()> {
        self.storage
            .reconcile_stale_runs_and_interactions("Interrupted by server restart")
            .await
    }

    #[must_use]
    pub fn is_workspace_active(&self, user_id: &str, workspace_uri: &str) -> bool {
        for item in &self.active_runs {
            let state = item.value();
            if state.user_id == user_id
                && state.workspace_uri == workspace_uri
                && state
                    .run
                    .lock()
                    .is_ok_and(|r| r.status == RunStatus::Running)
            {
                return true;
            }
        }
        false
    }

    pub async fn get_thread_snapshot(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> OrchResult<ThreadSnapshotResponseDto> {
        let thread = self
            .storage
            .get_thread(user_id, thread_id)
            .await?
            .ok_or_else(|| OrchError::not_found(format!("Thread not found: {thread_id}")))?;

        let (persisted_blocks, pending_interactions) = tokio::try_join!(
            self.storage.list_blocks(thread_id),
            self.storage.list_pending_interactions(user_id, thread_id)
        )?;

        let active = self
            .active_run_by_thread
            .get(thread_id)
            .map(|e| Arc::clone(e.value()));

        let mut merged: HashMap<String, TimelineBlockDto> = HashMap::new();
        for b in persisted_blocks {
            merged.insert(b.id().to_string(), b);
        }
        if let Some(ref act) = active {
            for item in &act.live_blocks {
                merged.insert(item.key().clone(), item.value().clone());
            }
        }

        let mut blocks: Vec<TimelineBlockDto> = merged.into_values().collect();
        blocks.sort_by_key(TimelineBlockDto::seq);

        let snapshot_seq = self.events.current_seq(user_id) as i64;
        let active_run = if let Some(ref act) = active {
            act.run.lock().ok().map(|r| r.clone())
        } else if thread.active_run_id.is_some() {
            self.storage
                .get_active_run_for_thread(user_id, thread_id)
                .await?
        } else {
            None
        };

        Ok(ThreadSnapshotResponseDto {
            thread: thread.into_summary_dto(),
            active_run,
            blocks,
            pending_interactions,
            snapshot_seq,
        })
    }

    pub async fn create_thread(
        &self,
        user_id: &str,
        req: CreateThreadRequestDto,
    ) -> OrchResult<ThreadSummaryDto> {
        let workspace_uri = req
            .workspace_uri
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&self.default_workspace_uri)
            .to_string();

        let existing_ws = self.storage.get_workspace(user_id, &workspace_uri).await?;
        let workspace_label = req
            .workspace_label
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .or_else(|| existing_ws.map(|w| w.label))
            .unwrap_or_else(|| DEFAULT_WORKSPACE_LABEL.to_string());

        self.storage
            .upsert_workspace(UpsertWorkspaceInput {
                user_id: user_id.to_string(),
                workspace_uri: workspace_uri.clone(),
                label: workspace_label.clone(),
                repo_url: None,
                sandbox_id: None,
            })
            .await?;

        let model_id = req.model_id.unwrap_or_else(|| DEFAULT_MODEL_ID.to_string());
        if !is_valid_model_id(Some(&model_id)) {
            return Err(OrchError::bad_request(format!(
                "Unsupported model: {model_id}"
            )));
        }

        let title = req
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("New conversation")
            .to_string();

        let created = self
            .storage
            .create_thread(CreateThreadInput {
                id: format!("thr_{}", Uuid::new_v4()),
                user_id: user_id.to_string(),
                title,
                workspace_uri,
                workspace_label,
                model_id,
                thinking_level: req.thinking_level.unwrap_or(DEFAULT_THINKING_LEVEL),
            })
            .await?;

        let summary = created.into_summary_dto();
        let summary_clone = summary.clone();
        self.events.publish_user(user_id, |seq| {
            UserEventDto::ThreadCreated {
                seq,
                thread: summary_clone,
            }
        });
        Ok(summary)
    }

    pub async fn delete_thread(&self, user_id: &str, thread_id: &str) -> OrchResult<bool> {
        let active = self
            .active_run_by_thread
            .get(thread_id)
            .map(|e| Arc::clone(e.value()));
        if let Some(act) = active
            && act.user_id == user_id
        {
            let run_id = act.run.lock().map(|r| r.id.clone()).unwrap_or_default();
            if !run_id.is_empty() {
                let _ = self.cancel_run(user_id, &run_id).await;
            }
            act.wait_done().await;
        }
        let ok = self.storage.delete_thread(user_id, thread_id).await?;
        if ok {
            let tid = thread_id.to_string();
            self.events
                .publish_user(user_id, |seq| UserEventDto::ThreadDeleted {
                    seq,
                    thread_id: tid,
                });
        }
        Ok(ok)
    }

    pub async fn cancel_runs_for_workspace(&self, user_id: &str, workspace_uri: &str) {
        let matching: Vec<Arc<ActiveRunState>> = self
            .active_runs
            .iter()
            .filter(|e| {
                let s = e.value();
                s.user_id == user_id && s.workspace_uri == workspace_uri
            })
            .map(|e| Arc::clone(e.value()))
            .collect();

        for state in &matching {
            let rid = state.run.lock().ok().map(|r| r.id.clone());
            if let Some(rid) = rid {
                let _ = self.cancel_run(user_id, &rid).await;
            }
        }
        for state in &matching {
            state.wait_done().await;
        }
    }

    pub async fn start_run(
        self: &Arc<Self>,
        user_id: &str,
        thread_id: &str,
        req: SendPromptRequestDto,
    ) -> OrchResult<StartRunResponseDto> {
        if self.active_run_by_thread.contains_key(thread_id)
            || !self.starting_threads.insert(thread_id.to_string())
        {
            return Err(OrchError::conflict(
                "A run is already active on this thread; use steer instead.",
            ));
        }

        let _start_guard = DropGuard::new(thread_id.to_string(), |tid| {
            self.starting_threads.remove(&tid);
        });

        let thread = self
            .storage
            .get_thread(user_id, thread_id)
            .await?
            .ok_or_else(|| OrchError::not_found(format!("Thread not found: {thread_id}")))?;

        self.hooks.check_budget_before_run(user_id).await?;

        let next_model_id = req.model_id.unwrap_or_else(|| thread.model_id.clone());
        if !is_valid_model_id(Some(&next_model_id)) {
            return Err(OrchError::bad_request(format!(
                "Unsupported model: {next_model_id}"
            )));
        }
        let next_thinking = req.thinking_level.unwrap_or(thread.thinking_level);
        if next_model_id != thread.model_id || next_thinking != thread.thinking_level {
            self.storage
                .update_thread(
                    user_id,
                    thread_id,
                    ThreadPatch {
                        model_id: Some(next_model_id.clone()),
                        thinking_level: Some(next_thinking),
                        ..Default::default()
                    },
                )
                .await?;
        }

        let run_id = format!("run_{}", Uuid::new_v4());
        let run = self.storage.create_run(&run_id, thread_id, user_id).await?;

        // Ensure run is marked failed if initialization fails before spawn.
        let mut init_guard = DropGuard::new(Some(run_id.clone()), |maybe_id| {
            if let Some(rid) = maybe_id {
                let storage = self.storage.clone();
                tokio::spawn(async move {
                    let _ = storage
                        .update_run_status(
                            &rid,
                            RunStatus::Failed,
                            Some(Some(now_iso())),
                            Some(Some("Failed to initialize run".to_string())),
                        )
                        .await;
                });
            }
        });

        let now_ms = now_millis();
        let user_block = self
            .storage
            .insert_block(TimelineBlockDto::User {
                id: format!("blk_{}", Uuid::new_v4()),
                thread_id: thread_id.to_string(),
                run_id: run.id.clone(),
                seq: 0,
                text: req.text.clone(),
                attachments: req.attachments.clone(),
                started_at: now_ms,
                finished_at: Some(now_ms),
                duration_ms: Some(0),
            })
            .await?;

        let model_def = find_model_definition(&next_model_id)
            .ok_or_else(|| OrchError::bad_request(format!("Unsupported model: {next_model_id}")))?;
        let now_str = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
        self.storage
            .append_llm_message(
                format!("msg_{}", Uuid::new_v4()),
                thread_id.to_string(),
                "user".to_string(),
                to_user_openai_message(&req.text, &req.attachments, model_def.vision),
                now_str.clone(),
            )
            .await?;

        let updated_thread = self
            .storage
            .update_thread(
                user_id,
                thread_id,
                ThreadPatch {
                    updated_at: Some(now_str),
                    ..Default::default()
                },
            )
            .await?
            .unwrap_or(thread);

        let tid_owned = thread_id.to_string();
        let run_clone = run.clone();
        self.events.publish_user(user_id, |seq| UserEventDto::RunStarted {
            seq,
            thread_id: tid_owned.clone(),
            run: run_clone,
        });
        let blk_start = user_block.clone();
        self.events.publish_user(user_id, |seq| UserEventDto::BlockStarted {
            seq,
            thread_id: tid_owned.clone(),
            block: blk_start,
        });
        let blk_fin = user_block.clone();
        self.events.publish_user(user_id, |seq| UserEventDto::BlockFinished {
            seq,
            thread_id: tid_owned.clone(),
            block: blk_fin,
        });
        let thr_sum = updated_thread.clone().into_summary_dto();
        self.events.publish_user(user_id, |seq| UserEventDto::ThreadUpdated {
            seq,
            thread: thr_sum,
        });

        let state = Arc::new(ActiveRunState {
            run: Mutex::new(run.clone()),
            user_id: user_id.to_string(),
            thread_id: thread_id.to_string(),
            workspace_uri: updated_thread.workspace_uri.clone(),
            cancel_token: CancellationToken::new(),
            steer_queue: Mutex::new(VecDeque::new()),
            live_blocks: DashMap::new(),
            interaction_waiters: Mutex::new(HashMap::new()),
            last_flush_at: Mutex::new(None),
            flush_lock: AsyncMutex::new(()),
            closing: Mutex::new(false),
            finished_notify: Notify::new(),
            finished_flag: Mutex::new(false),
        });

        self.active_runs.insert(run.id.clone(), Arc::clone(&state));
        self.active_run_by_thread
            .insert(thread_id.to_string(), Arc::clone(&state));
        // Armed & registered cleanly: disarm failure DropGuard.
        *init_guard = None;
        DropGuard::dismiss(init_guard);

        if updated_thread.title == "New conversation" && !req.text.trim().is_empty() {
            let this = Arc::clone(self);
            let uid = user_id.to_string();
            let tid = thread_id.to_string();
            let prompt = req.text.clone();
            let token = state.cancel_token.clone();
            tokio::spawn(async move {
                this.auto_generate_title(&uid, &tid, &prompt, token).await;
            });
        }

        let this = Arc::clone(self);
        let state_run = Arc::clone(&state);
        tokio::spawn(async move {
            this.execute_run_loop(state_run, updated_thread).await;
        });

        Ok(StartRunResponseDto { run, user_block })
    }

    pub fn steer_thread(
        &self,
        user_id: &str,
        thread_id: &str,
        req: SteerRunRequestDto,
    ) -> OrchResult<()> {
        let active = self
            .active_run_by_thread
            .get(thread_id)
            .map(|e| Arc::clone(e.value()))
            .filter(|s| s.user_id == user_id)
            .ok_or_else(|| OrchError::not_found("No active run on this thread to steer"))?;

        if active.is_closing() || active.cancel_token.is_cancelled() {
            return Err(OrchError::conflict(
                "Run is finishing; start a new prompt instead.",
            ));
        }
        if req.attachments.len() > MAX_ATTACHMENT_COUNT {
            return Err(OrchError::bad_request(format!(
                "Too many attachments (max {MAX_ATTACHMENT_COUNT})"
            )));
        }
        let mut queue = active
            .steer_queue
            .lock()
            .map_err(|_| OrchError::internal("Steer queue lock poisoned"))?;
        if queue.len() >= MAX_STEER_QUEUE {
            return Err(OrchError::conflict(
                "Too many queued steering messages on this run.",
            ));
        }
        queue.push_back(SteerItem {
            text: req.text,
            attachments: req.attachments,
        });
        Ok(())
    }

    pub async fn cancel_run(&self, user_id: &str, run_id: &str) -> OrchResult<bool> {
        let active = self
            .active_runs
            .get(run_id)
            .map(|e| Arc::clone(e.value()))
            .filter(|s| s.user_id == user_id);

        let Some(state) = active else {
            let Some(stored) = self.storage.get_run(user_id, run_id).await? else {
                return Ok(false);
            };
            if stored.status.is_active() {
                self.expire_run_interactions(user_id, run_id).await?;
                if let Some(finished) = self
                    .storage
                    .update_run_status(run_id, RunStatus::Cancelled, Some(Some(now_iso())), None)
                    .await?
                {
                    let tid = stored.thread_id.clone();
                    self.events.publish_user(user_id, |seq| {
                        UserEventDto::RunFinished {
                            seq,
                            thread_id: tid,
                            run: finished,
                        }
                    });
                }
            }
            return Ok(true);
        };

        state.cancel_token.cancel();
        if let Ok(mut waiters) = state.interaction_waiters.lock() {
            for (_, tx) in waiters.drain() {
                let _ = tx.send(Err(OrchError::conflict("Run cancelled by user")));
            }
        }
        Ok(true)
    }

    pub async fn respond_interaction(
        &self,
        user_id: &str,
        interaction_id: &str,
        resolution: InteractionResolution,
    ) -> OrchResult<InteractionDto> {
        let existing = self
            .storage
            .get_interaction(interaction_id)
            .await?
            .filter(|rec| rec.user_id == user_id)
            .ok_or_else(|| {
                OrchError::not_found(format!("Interaction not found: {interaction_id}"))
            })?;

        if existing.interaction.status() != InteractionStatus::Pending {
            return Ok(existing.interaction);
        }

        let thread = self
            .storage
            .get_thread(user_id, existing.interaction.thread_id())
            .await?
            .ok_or_else(|| {
                OrchError::not_found(format!(
                    "Thread not found: {}",
                    existing.interaction.thread_id()
                ))
            })?;

        let resolved = match self
            .storage
            .resolve_interaction(interaction_id, &resolution)
            .await?
        {
            Some(r) => r,
            None => {
                let latest = self
                    .storage
                    .get_interaction(interaction_id)
                    .await?
                    .ok_or_else(|| {
                        OrchError::not_found(format!("Interaction not found: {interaction_id}"))
                    })?;
                return Ok(latest.interaction);
            }
        };

        if let InteractionDto::Approval { command, .. } = &existing.interaction
            && let Some(decision) = resolution.decision
        {
            match decision {
                ApprovalDecision::AlwaysAllowCommand => {
                    let _ = self
                        .storage
                        .create_tool_policy(CreateToolPolicyInput {
                            id: format!("pol_{}", Uuid::new_v4()),
                            user_id: user_id.to_string(),
                            scope: ToolPolicyScope::Workspace,
                            workspace_uri: Some(thread.workspace_uri.clone()),
                            pattern: extract_command_prefix_pattern(command),
                        })
                        .await;
                }
                ApprovalDecision::AlwaysAllowWorkspace => {
                    let _ = self
                        .storage
                        .create_tool_policy(CreateToolPolicyInput {
                            id: format!("pol_{}", Uuid::new_v4()),
                            user_id: user_id.to_string(),
                            scope: ToolPolicyScope::Workspace,
                            workspace_uri: Some(thread.workspace_uri.clone()),
                            pattern: "*".to_string(),
                        })
                        .await;
                }
                ApprovalDecision::AllowOnce | ApprovalDecision::Deny => {}
            }
        }

        let dto = resolved.interaction;
        let dto_ev = dto.clone();
        let tid = dto.thread_id().to_string();
        self.events.publish_user(user_id, |seq| {
            UserEventDto::InteractionResolved {
                seq,
                thread_id: tid,
                interaction: dto_ev,
            }
        });
        self.hooks.on_interaction_resolved(user_id, &dto).await;

        if let Some(active) = self.active_runs.get(dto.run_id()).map(|e| Arc::clone(e.value()))
            && let Ok(mut waiters) = active.interaction_waiters.lock()
            && let Some(tx) = waiters.remove(interaction_id)
        {
            let _ = tx.send(Ok(resolution));
        }

        Ok(dto)
    }

    pub async fn dispose_all(&self) {
        let runs: Vec<Arc<ActiveRunState>> =
            self.active_runs.iter().map(|e| Arc::clone(e.value())).collect();
        for state in &runs {
            state.cancel_token.cancel();
            if let Ok(mut waiters) = state.interaction_waiters.lock() {
                for (_, tx) in waiters.drain() {
                    let _ = tx.send(Err(OrchError::unavailable("Server shutting down")));
                }
            }
        }
        for state in &runs {
            state.wait_done().await;
        }
        self.active_runs.clear();
        self.active_run_by_thread.clear();
    }

    async fn expire_run_interactions(&self, user_id: &str, run_id: &str) -> OrchResult<()> {
        let expired_list = self
            .storage
            .expire_pending_interactions_for_run(run_id)
            .await?;
        for rec in expired_list {
            let tid = rec.interaction.thread_id().to_string();
            let item_ev = rec.interaction.clone();
            self.events.publish_user(user_id, |seq| {
                UserEventDto::InteractionResolved {
                    seq,
                    thread_id: tid,
                    interaction: item_ev,
                }
            });
            self.hooks
                .on_interaction_resolved(user_id, &rec.interaction)
                .await;
        }
        Ok(())
    }

    async fn auto_generate_title(
        &self,
        user_id: &str,
        thread_id: &str,
        user_prompt: &str,
        cancel_token: CancellationToken,
    ) {
        if cancel_token.is_cancelled() {
            return;
        }
        let Ok(endpoint) = self.hooks.resolve_utility_llm_endpoint().await else {
            return;
        };
        let title_res = tokio::select! {
            _ = cancel_token.cancelled() => return,
            res = generate_thread_title(&self.http, &endpoint, user_prompt) => res,
        };
        match title_res {
            Ok(title) => {
                if cancel_token.is_cancelled() {
                    return;
                }
                if let Ok(Some(updated)) = self
                    .storage
                    .update_thread(
                        user_id,
                        thread_id,
                        ThreadPatch {
                            title: Some(title),
                            ..Default::default()
                        },
                    )
                    .await
                {
                    let summary = updated.into_summary_dto();
                    self.events.publish_user(user_id, |seq| {
                        UserEventDto::ThreadUpdated {
                            seq,
                            thread: summary,
                        }
                    });
                }
            }
            Err(err) => {
                if !cancel_token.is_cancelled() {
                    self.hooks
                        .on_error(&err.to_string(), &format!("autoTitle:{thread_id}"));
                }
            }
        }
    }

    async fn flush_block(&self, state: &ActiveRunState, block: &TimelineBlockDto, force: bool) {
        state.live_blocks.insert(block.id().to_string(), block.clone());
        let should_flush_now = if force {
            true
        } else {
            let mut last = state
                .last_flush_at
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let now = Instant::now();
            match *last {
                Some(prev) if now.duration_since(prev) < Duration::from_millis(CHECKPOINT_FLUSH_MS) => {
                    false
                }
                _ => {
                    *last = Some(now);
                    true
                }
            }
        };

        if should_flush_now {
            let _lock = state.flush_lock.lock().await;
            if let Ok(mut last) = state.last_flush_at.lock() {
                *last = Some(Instant::now());
            }
            if let Err(err) = self.storage.update_block(block).await {
                self.hooks
                    .on_error(&err.to_string(), &format!("flushBlock:{}", block.id()));
            }
        }
    }

    async fn execute_run_loop(&self, state: Arc<ActiveRunState>, initial_thread: StoredThreadRecord) {
        let user_id = state.user_id.clone();
        let thread_id = state.thread_id.clone();
        let run_id = state
            .run
            .lock()
            .map(|r| r.id.clone())
            .unwrap_or_default();

        // DropGuard guarantees cleanup & run_finished notification even on cancellation or panic.
        let _active_guard = DropGuard::new((), |_| {
            state.set_closing();
            self.active_runs.remove(&run_id);
            if let Some(curr) = self.active_run_by_thread.get(&thread_id)
                && curr.run.lock().is_ok_and(|r| r.id == run_id)
            {
                drop(curr);
                self.active_run_by_thread.remove(&thread_id);
            }
            state.mark_done();
        });

        let mut current_thread = initial_thread;
        let mut current_worked: Option<TimelineBlockDto> = None;
        let mut current_response: Option<TimelineBlockDto> = None;

        let outcome = self
            .run_loop_inner(
                &state,
                &mut current_thread,
                &mut current_worked,
                &mut current_response,
            )
            .await;

        state.set_closing();

        if let Some(resp) = current_response.take() {
            let now_ms = now_millis();
            let finished = close_response_dto(resp, now_ms);
            self.flush_block(&state, &finished, true).await;
            let tid = thread_id.clone();
            self.events.publish_user(&user_id, |seq| {
                UserEventDto::BlockFinished {
                    seq,
                    thread_id: tid,
                    block: finished,
                }
            });
        }
        if let Some(worked) = current_worked.take() {
            let now_ms = now_millis();
            let finished = close_worked_dto(worked, now_ms);
            self.flush_block(&state, &finished, true).await;
            let tid = thread_id.clone();
            self.events.publish_user(&user_id, |seq| {
                UserEventDto::BlockFinished {
                    seq,
                    thread_id: tid,
                    block: finished,
                }
            });
        }

        let _ = self.expire_run_interactions(&user_id, &run_id).await;

        let (final_status, final_error) = match outcome {
            Ok(status) => (status, None),
            Err(err) => {
                if state.cancel_token.is_cancelled() {
                    (RunStatus::Cancelled, None)
                } else {
                    let msg = err.to_string();
                    self.hooks.on_error(&msg, &format!("run:{run_id}"));
                    (RunStatus::Failed, Some(msg))
                }
            }
        };

        if let Ok(Some(finished_run)) = self
            .storage
            .update_run_status(
                &run_id,
                final_status,
                Some(Some(now_iso())),
                Some(final_error),
            )
            .await
        {
            let tid = thread_id.clone();
            let fr_ev = finished_run.clone();
            self.events.publish_user(&user_id, |seq| {
                UserEventDto::RunFinished {
                    seq,
                    thread_id: tid,
                    run: fr_ev,
                }
            });

            if let Ok(Some(latest_thread)) = self
                .storage
                .update_thread(
                    &user_id,
                    &thread_id,
                    ThreadPatch {
                        updated_at: Some(now_iso()),
                        ..Default::default()
                    },
                )
                .await
            {
                let summary = latest_thread.clone().into_summary_dto();
                self.events.publish_user(&user_id, |seq| {
                    UserEventDto::ThreadUpdated {
                        seq,
                        thread: summary,
                    }
                });
                self.hooks
                    .on_run_finished(&user_id, &latest_thread, &finished_run)
                    .await;
            }
        }
    }

    async fn run_loop_inner(
        &self,
        state: &ActiveRunState,
        current_thread: &mut StoredThreadRecord,
        current_worked: &mut Option<TimelineBlockDto>,
        current_response: &mut Option<TimelineBlockDto>,
    ) -> OrchResult<RunStatus> {
        let user_id = &state.user_id;
        let thread_id = &state.thread_id;
        let run_id = state
            .run
            .lock()
            .map(|r| r.id.clone())
            .unwrap_or_default();
        let mut compaction_skipped_at_llm_count: isize = -1;

        let model_def = find_model_definition(&current_thread.model_id).ok_or_else(|| {
            OrchError::bad_request(format!("Unsupported model: {}", current_thread.model_id))
        })?;
        let exec = self
            .hooks
            .resolve_execution_driver(user_id, &current_thread.workspace_uri)
            .await?;
        let exec_cwd = exec.cwd();

        let connected_toolkits = self
            .gateway
            .list_connected_toolkits(user_id)
            .await
            .unwrap_or_else(|err| {
                self.hooks
                    .on_error(&err.to_string(), &format!("listConnectedToolkits:{user_id}"));
                Vec::new()
            });

        let mut composio_session_id: Option<String> = None;
        let mut composio_tools: Vec<Value> = Vec::new();
        let mut composio_tool_names: HashSet<String> = HashSet::new();

        match self.gateway.get_composio_meta_tools(user_id).await {
            Ok(meta) => {
                composio_session_id = Some(meta.session_id);
                composio_tools = normalize_composio_tools_for_openai(&meta.tools);
                for t in &composio_tools {
                    if let Some(name) = t.pointer("/function/name").and_then(Value::as_str) {
                        composio_tool_names.insert(name.to_string());
                    }
                }
            }
            Err(err) => {
                if !state.cancel_token.is_cancelled() {
                    self.hooks.on_error(
                        &err.to_string(),
                        &format!("getComposioMetaTools:{user_id}"),
                    );
                }
            }
        }

        let mut all_tools = build_core_tool_definitions();
        all_tools.extend(composio_tools);

        for step in 0usize.. {
            if state.cancel_token.is_cancelled() {
                return Ok(RunStatus::Cancelled);
            }
            let had_steer = state
                .steer_queue
                .lock()
                .is_ok_and(|q| !q.is_empty());
            if step >= MAX_MAIN_STEPS && !had_steer {
                break;
            }

            self.hooks.check_budget_before_run(user_id).await?;
            self.drain_steer_queue(
                state,
                current_worked,
                current_response,
                model_def.vision,
            )
            .await?;

            if let Some(fresh) = self.storage.get_thread(user_id, thread_id).await? {
                *current_thread = fresh;
            }
            let mut llm_rows = self
                .storage
                .list_llm_messages(thread_id, current_thread.summary_up_to_seq)
                .await?;

            let threshold = (COMPACTION_THRESHOLD_RATIO * model_def.context_window as f64) as i64;
            if current_thread.last_prompt_tokens >= threshold
                && (llm_rows.len() as isize) > compaction_skipped_at_llm_count
            {
                let compacted = self
                    .run_compaction(state, current_thread, model_def.context_window)
                    .await;
                if !compacted {
                    compaction_skipped_at_llm_count = llm_rows.len() as isize;
                } else {
                    if let Some(fresh) = self.storage.get_thread(user_id, thread_id).await? {
                        *current_thread = fresh;
                    }
                    llm_rows = self
                        .storage
                        .list_llm_messages(thread_id, current_thread.summary_up_to_seq)
                        .await?;
                    compaction_skipped_at_llm_count =
                        if current_thread.last_prompt_tokens >= threshold {
                            llm_rows.len() as isize
                        } else {
                            -1
                        };
                }
            }

            let integration_note = if connected_toolkits.is_empty() {
                String::new()
            } else {
                format!(
                    "\nConnected user integrations available via Composio meta-tools: {}.",
                    connected_toolkits.join(", ")
                )
            };
            let summary_note = match &current_thread.summary {
                Some(sum) if !sum.is_empty() => {
                    format!("\n\n<compacted-session-summary>\n{sum}\n</compacted-session-summary>")
                }
                _ => String::new(),
            };

            let mut openai_messages = Vec::with_capacity(llm_rows.len() + 1);
            openai_messages.push(json!({
                "role": "system",
                "content": format!("{BASE_SYSTEM_PROMPT}\nWorkspace path: {exec_cwd}{integration_note}{summary_note}")
            }));
            for r in llm_rows {
                openai_messages.push(r.message_json);
            }

            let endpoint = self.hooks.resolve_main_llm_endpoint().await?;
            let mut req_body = json!({
                "model": current_thread.model_id,
                "messages": openai_messages,
                "tools": all_tools,
                "max_tokens": model_def.max_tokens,
                "stream": true,
                "stream_options": { "include_usage": true }
            });
            if model_def.reasoning
                && let Some(obj) = req_body.as_object_mut()
            {
                obj.insert(
                    "reasoning_effort".to_string(),
                    serde_json::to_value(current_thread.thinking_level).unwrap_or(Value::Null),
                );
            }

            let url = format!("{}/chat/completions", endpoint.base_url.trim_end_matches('/'));
            let resp = tokio::select! {
                _ = state.cancel_token.cancelled() => return Ok(RunStatus::Cancelled),
                res = self.http.post(&url).bearer_auth(&endpoint.api_key).json(&req_body).send() => {
                    res.map_err(|e| OrchError::upstream(format!("LLM request failed: {e}")))?
                }
            };

            if !resp.status().is_success() {
                let status = resp.status();
                let err_body = resp.text().await.unwrap_or_default();
                return Err(OrchError::upstream(format!(
                    "LLM HTTP {status}: {err_body}"
                )));
            }

            let mut stream = resp.bytes_stream().eventsource();
            let mut assistant_content = String::new();
            let mut usage_report: Option<(i64, i64)> = None;
            let mut active_thought: Option<WorkedThoughtItemDto> = None;

            struct AccToolCall {
                id: String,
                has_explicit_id: bool,
                name: String,
                arguments: String,
            }
            let mut tool_calls: Vec<AccToolCall> = Vec::new();
            let mut tool_calls_by_key: HashMap<String, usize> = HashMap::new();

            loop {
                let ev_opt = tokio::select! {
                    _ = state.cancel_token.cancelled() => return Ok(RunStatus::Cancelled),
                    next_ev = stream.next() => next_ev,
                };
                let Some(ev_res) = ev_opt else { break };
                let ev = ev_res
                    .map_err(|e| OrchError::upstream(format!("LLM SSE stream error: {e}")))?;
                let data = ev.data.trim();
                if data.is_empty() || data == "[DONE]" {
                    continue;
                }
                let Ok(chunk) = serde_json::from_str::<Value>(data) else {
                    continue;
                };

                if let Some(usage) = chunk.get("usage").and_then(Value::as_object) {
                    let pt = usage
                        .get("prompt_tokens")
                        .and_then(Value::as_i64)
                        .unwrap_or(0);
                    let ct = usage
                        .get("completion_tokens")
                        .and_then(Value::as_i64)
                        .unwrap_or(0);
                    usage_report = Some((pt, ct));
                }

                let Some(delta) = chunk.pointer("/choices/0/delta").and_then(Value::as_object)
                else {
                    continue;
                };

                let reasoning_delta = delta
                    .get("reasoning_content")
                    .or_else(|| delta.get("reasoning"))
                    .and_then(Value::as_str);

                if let Some(r_delta) = reasoning_delta
                    && !r_delta.is_empty()
                {
                    let worked = self
                        .ensure_worked_block(state, current_worked, current_response)
                        .await?;
                    let block_id = worked.id().to_string();
                    if let Some(ref mut thought) = active_thought {
                        thought.text.push_str(r_delta);
                        let item_id = thought.id.clone();
                        update_worked_item(worked, &WorkedItemDto::Thought(thought.clone()));
                        self.flush_block(state, worked, false).await;
                        let tid = thread_id.clone();
                        let rid = run_id.clone();
                        let bid = block_id;
                        let d = r_delta.to_string();
                        self.events.publish_user(user_id, |seq| {
                            UserEventDto::WorkedItemDelta {
                                seq,
                                thread_id: tid,
                                run_id: rid,
                                block_id: bid,
                                item_id,
                                delta: d,
                            }
                        });
                    } else {
                        let thought = WorkedThoughtItemDto {
                            id: format!("thm_{}", Uuid::new_v4()),
                            text: r_delta.to_string(),
                            started_at: now_millis(),
                            finished_at: None,
                            duration_ms: None,
                        };
                        let item_dto = WorkedItemDto::Thought(thought.clone());
                        active_thought = Some(thought);
                        push_worked_item(worked, item_dto.clone());
                        self.flush_block(state, worked, true).await;
                        let tid = thread_id.clone();
                        let rid = run_id.clone();
                        let bid = block_id;
                        self.events.publish_user(user_id, |seq| {
                            UserEventDto::WorkedItemStarted {
                                seq,
                                thread_id: tid,
                                run_id: rid,
                                block_id: bid,
                                item: item_dto,
                            }
                        });
                    }
                }

                if let Some(c_delta) = delta.get("content").and_then(Value::as_str)
                    && !c_delta.is_empty()
                {
                    self.close_active_thought(state, current_worked, &mut active_thought)
                        .await;
                    assistant_content.push_str(c_delta);
                    let resp_blk = self
                        .ensure_response_block(state, current_worked, current_response)
                        .await?;
                    let block_id = resp_blk.id().to_string();
                    if let TimelineBlockDto::Response { text, .. } = resp_blk {
                        text.push_str(c_delta);
                    }
                    self.flush_block(state, resp_blk, false).await;
                    let tid = thread_id.clone();
                    let rid = run_id.clone();
                    let d = c_delta.to_string();
                    self.events.publish_user(user_id, |seq| {
                        UserEventDto::BlockDelta {
                            seq,
                            thread_id: tid,
                            run_id: rid,
                            block_id,
                            delta: d,
                        }
                    });
                }

                if let Some(tc_arr) = delta.get("tool_calls").and_then(Value::as_array) {
                    for tc_delta in tc_arr {
                        let tc_id_opt = tc_delta.get("id").and_then(Value::as_str);
                        let idx_key = tc_delta
                            .get("index")
                            .and_then(Value::as_i64)
                            .map(|n| n.to_string())
                            .or_else(|| tc_id_opt.map(ToOwned::to_owned))
                            .unwrap_or_else(|| tool_calls.len().to_string());

                        let needs_new = match tool_calls_by_key.get(&idx_key) {
                            None => true,
                            Some(&pos) => {
                                let existing = &tool_calls[pos];
                                tc_id_opt.is_some_and(|nid| {
                                    existing.has_explicit_id && nid != existing.id
                                })
                            }
                        };

                        let pos = if needs_new {
                            let new_pos = tool_calls.len();
                            tool_calls.push(AccToolCall {
                                id: tc_id_opt
                                    .map(ToOwned::to_owned)
                                    .unwrap_or_else(|| format!("call_{}", Uuid::new_v4())),
                                has_explicit_id: tc_id_opt.is_some(),
                                name: String::new(),
                                arguments: String::new(),
                            });
                            tool_calls_by_key.insert(idx_key, new_pos);
                            new_pos
                        } else {
                            let p = tool_calls_by_key[&idx_key];
                            if let Some(nid) = tc_id_opt
                                && !tool_calls[p].has_explicit_id
                            {
                                tool_calls[p].id = nid.to_string();
                                tool_calls[p].has_explicit_id = true;
                            }
                            p
                        };

                        let entry = &mut tool_calls[pos];
                        if let Some(name_part) =
                            tc_delta.pointer("/function/name").and_then(Value::as_str)
                            && !name_part.is_empty()
                        {
                            if entry.name.is_empty() {
                                entry.name = name_part.to_string();
                            } else if entry.name != name_part {
                                entry.name.push_str(name_part);
                            }
                        }
                        if let Some(args_part) = tc_delta
                            .pointer("/function/arguments")
                            .and_then(Value::as_str)
                        {
                            entry.arguments.push_str(args_part);
                        }
                    }
                }
            }

            self.close_active_thought(state, current_worked, &mut active_thought)
                .await;

            if let Some((prompt_tokens, completion_tokens)) = usage_report {
                if prompt_tokens > 0 {
                    let _ = self
                        .storage
                        .update_thread(
                            user_id,
                            thread_id,
                            ThreadPatch {
                                last_prompt_tokens: Some(prompt_tokens),
                                ..Default::default()
                            },
                        )
                        .await;
                    let tid = thread_id.clone();
                    let cw = model_def.context_window;
                    self.events.publish_user(user_id, |seq| {
                        UserEventDto::UsageUpdated {
                            seq,
                            thread_id: tid,
                            prompt_tokens,
                            context_window: cw,
                        }
                    });
                }
                self.hooks
                    .on_turn_usage(
                        user_id,
                        thread_id,
                        prompt_tokens,
                        completion_tokens,
                        &current_thread.model_id,
                    )
                    .await;
            }

            if assistant_content.is_empty() && tool_calls.is_empty() {
                if state.steer_queue.lock().is_ok_and(|q| !q.is_empty())
                    && !state.cancel_token.is_cancelled()
                {
                    continue;
                }
                break;
            }

            let assistant_msg = if tool_calls.is_empty() {
                json!({
                    "role": "assistant",
                    "content": if assistant_content.is_empty() { Value::Null } else { Value::String(assistant_content) }
                })
            } else {
                let tc_json: Vec<Value> = tool_calls
                    .iter()
                    .map(|tc| {
                        json!({
                            "id": tc.id,
                            "type": "function",
                            "function": {
                                "name": tc.name,
                                "arguments": tc.arguments
                            }
                        })
                    })
                    .collect();
                json!({
                    "role": "assistant",
                    "content": if assistant_content.is_empty() { Value::Null } else { Value::String(assistant_content) },
                    "tool_calls": tc_json
                })
            };

            self.storage
                .append_llm_message(
                    format!("msg_{}", Uuid::new_v4()),
                    thread_id.to_string(),
                    "assistant".to_string(),
                    assistant_msg,
                    now_iso(),
                )
                .await?;

            if tool_calls.is_empty() {
                self.close_response_block(state, current_response).await;
                self.close_worked_block(state, current_worked).await;
                if state.steer_queue.lock().is_ok_and(|q| !q.is_empty())
                    && !state.cancel_token.is_cancelled()
                {
                    continue;
                }
                break;
            }

            self.close_response_block(state, current_response).await;
            let mut multimodal_followups: Vec<Value> = Vec::new();

            for tc in tool_calls {
                let (parsed_args, args_json_err) = parse_tool_call_arguments(Some(&tc.arguments));
                let mut tool_item = WorkedToolCallItemDto {
                    id: format!("tc_{}", Uuid::new_v4()),
                    tool_call_id: tc.id.clone(),
                    tool_name: tc.name.clone(),
                    args: Some(parsed_args.clone()),
                    display: infer_tool_display(&tc.name, Some(&parsed_args), Some(&exec_cwd)),
                    status: WorkedToolCallStatus::Running,
                    result: None,
                    is_error: Some(false),
                };

                {
                    let worked = self
                        .ensure_worked_block(state, current_worked, current_response)
                        .await?;
                    let block_id = worked.id().to_string();
                    let item_dto = WorkedItemDto::ToolCall(tool_item.clone());
                    push_worked_item(worked, item_dto.clone());
                    self.flush_block(state, worked, true).await;
                    let tid = thread_id.clone();
                    let rid = run_id.clone();
                    self.events.publish_user(user_id, |seq| {
                        UserEventDto::WorkedItemStarted {
                            seq,
                            thread_id: tid,
                            run_id: rid,
                            block_id,
                            item: item_dto,
                        }
                    });
                }

                let mut is_error = false;
                let mut denied = false;
                let tool_result_res: OrchResult<Value> = async {
                    if let Some(err_msg) = args_json_err {
                        return Err(OrchError::bad_request(err_msg));
                    }
                    let args_val = Value::Object(
                        parsed_args
                            .iter()
                            .map(|(k, v)| (k.clone(), v.clone()))
                            .collect(),
                    );

                    match tc.name.as_str() {
                        "run_command" => {
                            let cmd_args: RunCommandArgs = serde_json::from_value(args_val)
                                .map_err(|e| OrchError::bad_request(format!("Invalid run_command args: {e}")))?;
                            let allowed_by_policy = self
                                .storage
                                .has_matching_command_policy(
                                    user_id,
                                    &current_thread.workspace_uri,
                                    &cmd_args.command,
                                )
                                .await?;
                            let approved = if allowed_by_policy {
                                true
                            } else {
                                tool_item.status = WorkedToolCallStatus::WaitingApproval;
                                let worked = self
                                    .ensure_worked_block(state, current_worked, current_response)
                                    .await?;
                                let block_id = worked.id().to_string();
                                let item_dto = WorkedItemDto::ToolCall(tool_item.clone());
                                update_worked_item(worked, &item_dto);
                                self.flush_block(state, worked, true).await;
                                let tid = thread_id.clone();
                                let rid = run_id.clone();
                                self.events.publish_user(user_id, |seq| {
                                    UserEventDto::WorkedItemStarted {
                                        seq,
                                        thread_id: tid,
                                        run_id: rid,
                                        block_id,
                                        item: item_dto,
                                    }
                                });

                                let resolution = self
                                    .wait_for_interaction(
                                        state,
                                        current_thread,
                                        InteractionDto::Approval {
                                            id: format!("int_{}", Uuid::new_v4()),
                                            run_id: run_id.clone(),
                                            thread_id: thread_id.clone(),
                                            tool_call_id: tc.id.clone(),
                                            tool_name: "run_command".to_string(),
                                            command: cmd_args.command.clone(),
                                            cwd: cmd_args
                                                .cwd
                                                .clone()
                                                .unwrap_or_else(|| exec_cwd.clone()),
                                            status: InteractionStatus::Pending,
                                            decision: None,
                                            created_at: now_iso(),
                                            resolved_at: None,
                                        },
                                    )
                                    .await?;
                                resolution
                                    .decision
                                    .is_some_and(|d| d != ApprovalDecision::Deny)
                            };

                            if !approved {
                                denied = true;
                                Ok(json!({ "error": "Command execution denied by user." }))
                            } else {
                                let res = exec
                                    .run_command(&cmd_args.command, cmd_args.cwd.as_deref(), None)
                                    .await?;
                                Ok(serde_json::to_value(res).unwrap_or(Value::Null))
                            }
                        }
                        "ask_user" => {
                            let q_args: AskUserArgs = serde_json::from_value(args_val)
                                .map_err(|e| OrchError::bad_request(format!("Invalid ask_user args: {e}")))?;
                            let resolution = self
                                .wait_for_interaction(
                                    state,
                                    current_thread,
                                    InteractionDto::Question {
                                        id: format!("int_{}", Uuid::new_v4()),
                                        run_id: run_id.clone(),
                                        thread_id: thread_id.clone(),
                                        tool_call_id: tc.id.clone(),
                                        question: q_args.question,
                                        options: q_args.options.unwrap_or_default(),
                                        allow_free_text: q_args.allow_free_text.unwrap_or(true),
                                        status: InteractionStatus::Pending,
                                        answer: None,
                                        created_at: now_iso(),
                                        resolved_at: None,
                                    },
                                )
                                .await?;
                            Ok(json!({ "answer": resolution.answer.unwrap_or_default() }))
                        }
                        "web_search" => {
                            let ws_args: WebSearchArgsDto = serde_json::from_value(args_val)
                                .map_err(|e| OrchError::bad_request(format!("Invalid web_search args: {e}")))?;
                            let res = self.gateway.web_search(ws_args).await?;
                            Ok(serde_json::to_value(res).unwrap_or(Value::Null))
                        }
                        "update_status" => {
                            let status_args: UpdateStatusArgs = serde_json::from_value(args_val)
                                .map_err(|e| OrchError::bad_request(format!("Invalid update_status args: {e}")))?;
                            let next_status = apply_status_update(
                                current_thread.task_status.as_ref(),
                                status_args,
                            )?;
                            if let Some(updated) = self
                                .storage
                                .update_thread(
                                    user_id,
                                    thread_id,
                                    ThreadPatch {
                                        task_status: Some(next_status.clone()),
                                        ..Default::default()
                                    },
                                )
                                .await?
                            {
                                *current_thread = updated;
                            } else {
                                current_thread.task_status = next_status.clone();
                            }
                            let tid = thread_id.clone();
                            let st_ev = next_status.clone();
                            self.events.publish_user(user_id, |seq| {
                                UserEventDto::StatusUpdated {
                                    seq,
                                    thread_id: tid,
                                    status: st_ev,
                                }
                            });
                            self.hooks
                                .on_status_updated(user_id, current_thread, next_status.as_ref())
                                .await;
                            Ok(json!({ "status": next_status }))
                        }
                        _ if composio_tool_names.contains(&tc.name) => {
                            let Some(ref sess_id) = composio_session_id else {
                                return Err(OrchError::bad_request(
                                    "Composio session not initialized",
                                ));
                            };
                            let arg_map: Map<String, Value> = parsed_args
                                .iter()
                                .map(|(k, v)| (k.clone(), v.clone()))
                                .collect();
                            let res = self
                                .gateway
                                .execute_composio_meta_tool(user_id, sess_id, &tc.name, arg_map)
                                .await?;
                            Ok(serde_json::to_value(res).unwrap_or(Value::Null))
                        }
                        _ => {
                            let (out, img) = execute_direct_execution_tool(
                                &exec,
                                &tc.name,
                                &parsed_args,
                                model_def.vision,
                            )
                            .await?;
                            append_multimodal_followup(&mut multimodal_followups, img);
                            Ok(out)
                        }
                    }
                }
                .await;

                let tool_payload = match tool_result_res {
                    Ok(v) => v,
                    Err(err) => {
                        if state.cancel_token.is_cancelled() {
                            return Ok(RunStatus::Cancelled);
                        }
                        is_error = true;
                        json!({ "error": err.to_string() })
                    }
                };

                tool_item.status = if denied {
                    WorkedToolCallStatus::Denied
                } else if is_error {
                    WorkedToolCallStatus::Error
                } else {
                    WorkedToolCallStatus::Completed
                };
                tool_item.result = Some(tool_payload.clone());
                tool_item.is_error = Some(is_error);

                {
                    let worked = self
                        .ensure_worked_block(state, current_worked, current_response)
                        .await?;
                    let block_id = worked.id().to_string();
                    let item_dto = WorkedItemDto::ToolCall(tool_item);
                    update_worked_item(worked, &item_dto);
                    self.flush_block(state, worked, true).await;
                    let tid = thread_id.clone();
                    let rid = run_id.clone();
                    self.events.publish_user(user_id, |seq| {
                        UserEventDto::WorkedItemFinished {
                            seq,
                            thread_id: tid,
                            run_id: rid,
                            block_id,
                            item: item_dto,
                        }
                    });
                }

                let content_str = match &tool_payload {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                };
                self.storage
                    .append_llm_message(
                        format!("msg_{}", Uuid::new_v4()),
                        thread_id.to_string(),
                        "tool".to_string(),
                        json!({
                            "role": "tool",
                            "tool_call_id": tc.id,
                            "content": content_str
                        }),
                        now_iso(),
                    )
                    .await?;
            }

            if !multimodal_followups.is_empty() {
                self.storage
                    .append_llm_message(
                        format!("msg_{}", Uuid::new_v4()),
                        thread_id.to_string(),
                        "user".to_string(),
                        json!({ "role": "user", "content": multimodal_followups }),
                        now_iso(),
                    )
                    .await?;
            }
        }

        Ok(RunStatus::Completed)
    }

    async fn ensure_worked_block<'a>(
        &self,
        state: &ActiveRunState,
        current_worked: &'a mut Option<TimelineBlockDto>,
        current_response: &mut Option<TimelineBlockDto>,
    ) -> OrchResult<&'a mut TimelineBlockDto> {
        self.close_response_block(state, current_response).await;
        if current_worked.is_none() {
            let now_ms = now_millis();
            let run_id = state
                .run
                .lock()
                .map(|r| r.id.clone())
                .unwrap_or_default();
            let inserted = self
                .storage
                .insert_block(TimelineBlockDto::Worked {
                    id: format!("blk_{}", Uuid::new_v4()),
                    thread_id: state.thread_id.clone(),
                    run_id,
                    seq: 0,
                    items: Vec::new(),
                    started_at: now_ms,
                    finished_at: None,
                    duration_ms: None,
                })
                .await?;
            state
                .live_blocks
                .insert(inserted.id().to_string(), inserted.clone());
            let tid = state.thread_id.clone();
            let blk_ev = inserted.clone();
            self.events.publish_user(&state.user_id, |seq| {
                UserEventDto::BlockStarted {
                    seq,
                    thread_id: tid,
                    block: blk_ev,
                }
            });
            *current_worked = Some(inserted);
        }
        current_worked
            .as_mut()
            .ok_or_else(|| OrchError::internal("Missing worked block"))
    }

    async fn close_worked_block(
        &self,
        state: &ActiveRunState,
        current_worked: &mut Option<TimelineBlockDto>,
    ) {
        let Some(blk) = current_worked.take() else {
            return;
        };
        let finished = close_worked_dto(blk, now_millis());
        self.flush_block(state, &finished, true).await;
        let tid = state.thread_id.clone();
        self.events.publish_user(&state.user_id, |seq| {
            UserEventDto::BlockFinished {
                seq,
                thread_id: tid,
                block: finished,
            }
        });
    }

    async fn ensure_response_block<'a>(
        &self,
        state: &ActiveRunState,
        current_worked: &mut Option<TimelineBlockDto>,
        current_response: &'a mut Option<TimelineBlockDto>,
    ) -> OrchResult<&'a mut TimelineBlockDto> {
        self.close_worked_block(state, current_worked).await;
        if current_response.is_none() {
            let now_ms = now_millis();
            let run_id = state
                .run
                .lock()
                .map(|r| r.id.clone())
                .unwrap_or_default();
            let inserted = self
                .storage
                .insert_block(TimelineBlockDto::Response {
                    id: format!("blk_{}", Uuid::new_v4()),
                    thread_id: state.thread_id.clone(),
                    run_id,
                    seq: 0,
                    text: String::new(),
                    started_at: now_ms,
                    finished_at: None,
                    duration_ms: None,
                })
                .await?;
            state
                .live_blocks
                .insert(inserted.id().to_string(), inserted.clone());
            let tid = state.thread_id.clone();
            let blk_ev = inserted.clone();
            self.events.publish_user(&state.user_id, |seq| {
                UserEventDto::BlockStarted {
                    seq,
                    thread_id: tid,
                    block: blk_ev,
                }
            });
            *current_response = Some(inserted);
        }
        current_response
            .as_mut()
            .ok_or_else(|| OrchError::internal("Missing response block"))
    }

    async fn close_response_block(
        &self,
        state: &ActiveRunState,
        current_response: &mut Option<TimelineBlockDto>,
    ) {
        let Some(blk) = current_response.take() else {
            return;
        };
        let finished = close_response_dto(blk, now_millis());
        self.flush_block(state, &finished, true).await;
        let tid = state.thread_id.clone();
        self.events.publish_user(&state.user_id, |seq| {
            UserEventDto::BlockFinished {
                seq,
                thread_id: tid,
                block: finished,
            }
        });
    }

    async fn close_active_thought(
        &self,
        state: &ActiveRunState,
        current_worked: &mut Option<TimelineBlockDto>,
        active_thought: &mut Option<WorkedThoughtItemDto>,
    ) {
        let Some(mut thought) = active_thought.take() else {
            return;
        };
        let Some(worked) = current_worked.as_mut() else {
            return;
        };
        let finished_at = now_millis();
        thought.finished_at = Some(finished_at);
        thought.duration_ms = Some((finished_at - thought.started_at).max(0));
        let item_dto = WorkedItemDto::Thought(thought);
        update_worked_item(worked, &item_dto);
        self.flush_block(state, worked, true).await;
        let tid = state.thread_id.clone();
        let rid = state.run.lock().map(|r| r.id.clone()).unwrap_or_default();
        let bid = worked.id().to_string();
        self.events.publish_user(&state.user_id, |seq| {
            UserEventDto::WorkedItemFinished {
                seq,
                thread_id: tid,
                run_id: rid,
                block_id: bid,
                item: item_dto,
            }
        });
    }

    async fn drain_steer_queue(
        &self,
        state: &ActiveRunState,
        current_worked: &mut Option<TimelineBlockDto>,
        current_response: &mut Option<TimelineBlockDto>,
        allow_vision: bool,
    ) -> OrchResult<()> {
        let drained: Vec<SteerItem> = state
            .steer_queue
            .lock()
            .map(|mut q| q.drain(..).collect())
            .unwrap_or_default();
        if drained.is_empty() {
            return Ok(());
        }
        self.close_response_block(state, current_response).await;
        self.close_worked_block(state, current_worked).await;

        let run_id = state.run.lock().map(|r| r.id.clone()).unwrap_or_default();
        for steer in drained {
            let now_ms = now_millis();
            let user_block = self
                .storage
                .insert_block(TimelineBlockDto::User {
                    id: format!("blk_{}", Uuid::new_v4()),
                    thread_id: state.thread_id.clone(),
                    run_id: run_id.clone(),
                    seq: 0,
                    text: steer.text.clone(),
                    attachments: steer.attachments.clone(),
                    started_at: now_ms,
                    finished_at: Some(now_ms),
                    duration_ms: Some(0),
                })
                .await?;
            let tid = state.thread_id.clone();
            let blk_s = user_block.clone();
            self.events.publish_user(&state.user_id, |seq| {
                UserEventDto::BlockStarted {
                    seq,
                    thread_id: tid.clone(),
                    block: blk_s,
                }
            });
            self.events.publish_user(&state.user_id, |seq| {
                UserEventDto::BlockFinished {
                    seq,
                    thread_id: tid,
                    block: user_block,
                }
            });

            self.storage
                .append_llm_message(
                    format!("msg_{}", Uuid::new_v4()),
                    state.thread_id.clone(),
                    "user".to_string(),
                    to_user_openai_message(&steer.text, &steer.attachments, allow_vision),
                    now_iso(),
                )
                .await?;
        }
        Ok(())
    }

    async fn wait_for_interaction(
        &self,
        state: &ActiveRunState,
        thread: &StoredThreadRecord,
        interaction: InteractionDto,
    ) -> OrchResult<InteractionResolution> {
        let interaction_id = interaction.id().to_string();
        let run_id = state.run.lock().map(|r| r.id.clone()).unwrap_or_default();
        self.storage
            .create_interaction(&state.user_id, interaction.clone())
            .await?;

        if let Ok(Some(updated_run)) = self
            .storage
            .update_run_status(&run_id, RunStatus::WaitingInteraction, None, None)
            .await
            && let Ok(mut g) = state.run.lock()
        {
            *g = updated_run;
        }

        let latest_thread = self
            .storage
            .get_thread(&state.user_id, &state.thread_id)
            .await?
            .unwrap_or_else(|| thread.clone());

        let tid = state.thread_id.clone();
        let int_ev = interaction.clone();
        self.events.publish_user(&state.user_id, |seq| {
            UserEventDto::InteractionRequired {
                seq,
                thread_id: tid,
                interaction: int_ev,
            }
        });

        let mut summary = latest_thread.clone().into_summary_dto();
        summary.active_run_id = Some(run_id.clone());
        summary.active_run_status = Some(RunStatus::WaitingInteraction);
        self.events.publish_user(&state.user_id, |seq| {
            UserEventDto::ThreadUpdated {
                seq,
                thread: summary,
            }
        });
        self.hooks
            .on_interaction_created(&state.user_id, &latest_thread, &interaction)
            .await;

        let (tx, rx) = oneshot::channel();
        if let Ok(mut waiters) = state.interaction_waiters.lock() {
            waiters.insert(interaction_id.clone(), tx);
        }

        let _resume_guard = DropGuard::new((), |_| {
            if !state.cancel_token.is_cancelled() {
                let storage = self.storage.clone();
                let events = Arc::clone(&self.events);
                let uid = state.user_id.clone();
                let tid = state.thread_id.clone();
                let rid = run_id.clone();
                tokio::spawn(async move {
                    if let Ok(Some(resumed)) = storage
                        .update_run_status(&rid, RunStatus::Running, None, None)
                        .await
                        && let Ok(Some(thr)) = storage.get_thread(&uid, &tid).await
                    {
                        let mut sum = thr.into_summary_dto();
                        sum.active_run_id = Some(rid);
                        sum.active_run_status = Some(resumed.status);
                        events.publish_user(&uid, |seq| UserEventDto::ThreadUpdated {
                            seq,
                            thread: sum,
                        });
                    }
                });
            }
        });

        tokio::select! {
            _ = state.cancel_token.cancelled() => {
                Err(OrchError::conflict("Run cancelled by user"))
            }
            res = rx => {
                res.map_err(|_| OrchError::conflict("Interaction waiter closed"))?
            }
        }
    }

    async fn run_compaction(
        &self,
        state: &ActiveRunState,
        thread: &StoredThreadRecord,
        context_window: i64,
    ) -> bool {
        let started_at = now_millis();
        let Ok(rows) = self
            .storage
            .list_llm_messages(&thread.id, thread.summary_up_to_seq)
            .await
        else {
            return false;
        };
        if rows.len() <= 4 {
            return false;
        }
        let mut split_idx = rows.len() - 4;
        while split_idx > 0
            && (rows[split_idx].role == "tool"
                || is_attached_image_after_tool(&rows[split_idx], &rows[split_idx - 1]))
        {
            split_idx -= 1;
        }
        if split_idx == 0 {
            return false;
        }

        let run_id = state.run.lock().map(|r| r.id.clone()).unwrap_or_default();
        let Ok(mut block) = self
            .storage
            .insert_block(TimelineBlockDto::Compaction {
                id: format!("blk_{}", Uuid::new_v4()),
                thread_id: thread.id.clone(),
                run_id,
                seq: 0,
                status: CompactionStatus::Running,
                tokens_before: thread.last_prompt_tokens,
                tokens_after: None,
                context_window,
                threshold_pct: COMPACTION_THRESHOLD_PCT,
                summary: None,
                started_at,
                finished_at: None,
                duration_ms: None,
            })
            .await
        else {
            return false;
        };

        state.live_blocks.insert(block.id().to_string(), block.clone());
        let tid = thread.id.clone();
        let blk_start = block.clone();
        self.events.publish_user(&state.user_id, |seq| {
            UserEventDto::CompactionStarted {
                seq,
                thread_id: tid,
                block: blk_start,
            }
        });

        let to_compact = &rows[..split_idx];
        let kept = &rows[split_idx..];
        let compacted_up_to_seq = to_compact.last().map_or(0, |r| r.seq);

        let compact_msgs: Vec<Value> = to_compact.iter().map(|r| r.message_json.clone()).collect();
        let kept_msgs: Vec<Value> = kept.iter().map(|r| r.message_json.clone()).collect();

        let res = async {
            let endpoint = self.hooks.resolve_utility_llm_endpoint().await?;
            let (summary, est_after) = compact_messages_with_utility_model(
                &self.http,
                &endpoint,
                thread.summary.as_deref(),
                &compact_msgs,
                &kept_msgs,
            )
            .await?;

            self.storage
                .update_thread(
                    &state.user_id,
                    &thread.id,
                    ThreadPatch {
                        summary: Some(Some(summary.clone())),
                        summary_up_to_seq: Some(compacted_up_to_seq),
                        last_prompt_tokens: Some(est_after),
                        ..Default::default()
                    },
                )
                .await?;
            Ok::<_, OrchError>((summary, est_after))
        }
        .await;

        let finished_at = now_millis();
        match res {
            Ok((summary, est_after)) => {
                if let TimelineBlockDto::Compaction {
                    status,
                    tokens_after,
                    summary: sum_field,
                    finished_at: fin,
                    duration_ms,
                    ..
                } = &mut block
                {
                    *status = CompactionStatus::Completed;
                    *tokens_after = Some(est_after);
                    *sum_field = Some(summary);
                    *fin = Some(finished_at);
                    *duration_ms = Some((finished_at - started_at).max(0));
                }
                state.live_blocks.insert(block.id().to_string(), block.clone());
                let _ = self.storage.update_block(&block).await;
                let tid = thread.id.clone();
                let blk_fin = block.clone();
                self.events.publish_user(&state.user_id, |seq| {
                    UserEventDto::CompactionFinished {
                        seq,
                        thread_id: tid.clone(),
                        block: blk_fin,
                    }
                });
                let tid2 = thread.id.clone();
                self.events.publish_user(&state.user_id, |seq| {
                    UserEventDto::UsageUpdated {
                        seq,
                        thread_id: tid2,
                        prompt_tokens: est_after,
                        context_window,
                    }
                });
                true
            }
            Err(err) => {
                if let TimelineBlockDto::Compaction {
                    status,
                    finished_at: fin,
                    duration_ms,
                    ..
                } = &mut block
                {
                    *status = CompactionStatus::Failed;
                    *fin = Some(finished_at);
                    *duration_ms = Some((finished_at - started_at).max(0));
                }
                state.live_blocks.insert(block.id().to_string(), block.clone());
                let _ = self.storage.update_block(&block).await;
                let tid = thread.id.clone();
                let blk_fin = block;
                self.events.publish_user(&state.user_id, |seq| {
                    UserEventDto::CompactionFinished {
                        seq,
                        thread_id: tid,
                        block: blk_fin,
                    }
                });
                self.hooks
                    .on_error(&err.to_string(), &format!("compaction:{}", thread.id));
                false
            }
        }
    }
}

fn is_attached_image_after_tool(row: &StoredLlmMessage, prev: &StoredLlmMessage) -> bool {
    row.role == "user"
        && prev.role == "tool"
        && row.message_json.get("content").is_some_and(Value::is_array)
}

fn push_worked_item(block: &mut TimelineBlockDto, item: WorkedItemDto) {
    if let TimelineBlockDto::Worked { items, .. } = block {
        items.push(item);
    }
}

fn update_worked_item(block: &mut TimelineBlockDto, item: &WorkedItemDto) {
    if let TimelineBlockDto::Worked { items, .. } = block
        && let Some(existing) = items.iter_mut().find(|i| i.id() == item.id())
    {
        *existing = item.clone();
    }
}

fn close_response_dto(mut block: TimelineBlockDto, now_ms: i64) -> TimelineBlockDto {
    if let TimelineBlockDto::Response {
        started_at,
        finished_at,
        duration_ms,
        ..
    } = &mut block
    {
        *finished_at = Some(now_ms);
        *duration_ms = Some((now_ms - *started_at).max(0));
    }
    block
}

fn close_worked_dto(mut block: TimelineBlockDto, now_ms: i64) -> TimelineBlockDto {
    if let TimelineBlockDto::Worked {
        started_at,
        finished_at,
        duration_ms,
        ..
    } = &mut block
    {
        *finished_at = Some(now_ms);
        *duration_ms = Some((now_ms - *started_at).max(0));
    }
    block
}
