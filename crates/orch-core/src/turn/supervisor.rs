use std::any::Any;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use dashmap::mapref::entry::Entry;
use dashmap::DashMap;
use crate::wire::events::SessionStreamEvent;
use crate::wire::models::{ModelInfo, StartTurnResponse};
use rig::conversation::{StopCause, TurnEnd};
use rig_tools::workspace::Workspace;
use tokio::sync::{mpsc, RwLock};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::config;
use crate::error::{AppError, AppResult};
use crate::llm::{
    build_agent, build_user_message, generate_title, run_chat, AgentInputs, AttachmentRef,
    ChatRun, Effort, RunParams,
};
use crate::mcp::connect_mcp_endpoints;
use crate::tools::ToolContext;
use crate::traits::{LeaseAcquire, LeaseBeat, LlmProvider, RemoteShell, SessionStore};
use crate::turn::live_run::{spawn_session_stream, LiveRun};

#[async_trait]
pub trait TurnCallbacks: Send + Sync {
    async fn on_file_written(&self, _path: &str) {}
    async fn on_session_changed(&self, _session_id: &str, _running: bool, _title: Option<String>, _last_seq: i64) {}
    async fn on_title_generated(&self, _session_id: &str, _title: String, _last_seq: i64, _running: bool) {}
}

pub struct ResolvedTurnRuntime {
    pub workspace: Arc<dyn Workspace>,
    pub root: Option<PathBuf>,
    pub remote_shell: Option<Arc<dyn RemoteShell>>,
    pub attachments: Vec<AttachmentRef>,
    pub keep_alive: Option<Arc<dyn Any + Send + Sync>>,
}

#[async_trait]
pub trait TurnRuntimeResolver: Send + Sync {
    async fn resolve(&self) -> AppResult<ResolvedTurnRuntime>;
}

struct HeartbeatGuard {
    stop: CancellationToken,
    handle: Option<JoinHandle<()>>,
}

impl HeartbeatGuard {
    fn spawn(store: Arc<dyn SessionStore>, session_id: String, run: Arc<LiveRun>) -> Self {
        let stop = CancellationToken::new();
        let stop_child = stop.clone();
        let handle = tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(config::HEARTBEAT_SECS));
            ticker.tick().await;
            loop {
                tokio::select! {
                    biased;
                    _ = stop_child.cancelled() => return,
                    _ = run.cancel.cancelled() => return,
                    _ = ticker.tick() => {
                        tokio::select! {
                            biased;
                            _ = stop_child.cancelled() => return,
                            _ = run.cancel.cancelled() => return,
                            res = store.heartbeat(&session_id, &run.run_id) => match res {
                                Ok(LeaseBeat::Alive { cancel_requested: true }) | Ok(LeaseBeat::Lost) => {
                                    run.cancel.cancel();
                                    return;
                                }
                                Ok(LeaseBeat::Alive { cancel_requested: false }) | Err(_) => {}
                            }
                        }
                    }
                }
            }
        });
        Self { stop, handle: Some(handle) }
    }

    async fn shutdown(&mut self) {
        self.stop.cancel();
        if let Some(handle) = self.handle.take() {
            let _ = handle.await;
        }
    }
}

impl Drop for HeartbeatGuard {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

pub struct StartTurnParams {
    pub user_id: String,
    pub session_id: String,
    pub initial_seq: i64,
    pub existing_title: Option<String>,
    pub prompt: String,
    pub effective_prompt: String,
    pub model: ModelInfo,
    pub thinking_effort: Effort,
    pub platform: Option<String>,
    pub idempotency_key: Option<String>,
    pub workspace_display: Option<String>,
    pub environment_note: Option<String>,
    pub runtime: Arc<dyn TurnRuntimeResolver>,
    pub store: Arc<dyn SessionStore>,
    pub llm: Arc<dyn LlmProvider>,
    pub callbacks: Arc<dyn TurnCallbacks>,
}

#[derive(Clone)]
pub struct TurnSupervisor {
    active_runs: Arc<DashMap<(String, String), Arc<LiveRun>>>,
    shutdown: CancellationToken,
}

impl Default for TurnSupervisor {
    fn default() -> Self {
        Self::new(CancellationToken::new())
    }
}

impl TurnSupervisor {
    pub fn new(shutdown: CancellationToken) -> Self {
        Self { active_runs: Arc::new(DashMap::new()), shutdown }
    }

    pub fn active_run(&self, user_id: &str, session_id: &str) -> Option<Arc<LiveRun>> {
        self.active_runs
            .get(&(user_id.to_string(), session_id.to_string()))
            .map(|e| e.value().clone())
    }

    pub fn is_running(&self, user_id: &str, session_id: &str) -> bool {
        self.active_runs
            .get(&(user_id.to_string(), session_id.to_string()))
            .is_some_and(|r| !r.is_finished())
    }

    pub fn cancel(&self, user_id: &str, session_id: &str) -> bool {
        if let Some(run) = self
            .active_runs
            .get(&(user_id.to_string(), session_id.to_string()))
            .map(|e| e.value().clone())
            .filter(|r| !r.is_finished())
        {
            run.cancel.cancel();
            true
        } else {
            false
        }
    }

    pub fn evict(&self, user_id: &str, session_id: &str) {
        if let Some((_, run)) = self.active_runs.remove(&(user_id.to_string(), session_id.to_string())) {
            run.cancel.cancel();
        }
    }

    pub fn cancel_all(&self) {
        for entry in self.active_runs.iter() {
            entry.value().cancel.cancel();
        }
    }

    pub async fn wait_all_finished(&self) {
        let runs: Vec<Arc<LiveRun>> = self.active_runs.iter().map(|e| e.value().clone()).collect();
        for run in runs {
            run.wait_finished().await;
        }
    }

    pub fn stream_session(
        &self,
        store: Arc<dyn SessionStore>,
        user_id: &str,
        session_id: String,
        after_seq: i64,
    ) -> mpsc::Receiver<SessionStreamEvent> {
        let live = self.active_run(user_id, &session_id);
        spawn_session_stream(store, live, self.shutdown.clone(), session_id, after_seq)
    }

    pub async fn start_turn(&self, params: StartTurnParams) -> AppResult<StartTurnResponse> {
        let idempotency_key = params
            .idempotency_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        if let Some(ref key) = idempotency_key
            && let Some((run_id, base_seq)) = params.store.check_idempotency(&params.session_id, key).await?
        {
            return Ok(StartTurnResponse { run_id, base_seq });
        }

        let map_key = (params.user_id.clone(), params.session_id.clone());
        let run = LiveRun::new(
            params.user_id.clone(),
            uuid::Uuid::new_v4().to_string(),
            params.initial_seq,
            idempotency_key.clone(),
        );

        let existing = match self.active_runs.entry(map_key.clone()) {
            Entry::Occupied(mut occupied) => {
                let current = occupied.get().clone();
                if idempotency_key.is_some() && current.idempotency_key == idempotency_key {
                    Some(StartTurnResponse {
                        run_id: current.run_id.clone(),
                        base_seq: current.base_seq(),
                    })
                } else {
                    if !current.is_finished() {
                        return Err(AppError::RunConflict);
                    }
                    occupied.insert(run.clone());
                    None
                }
            }
            Entry::Vacant(slot) => {
                slot.insert(run.clone());
                None
            }
        };
        if let Some(ack) = existing {
            return Ok(ack);
        }

        match params.store.acquire_run(&params.session_id, &run.run_id).await {
            Ok(LeaseAcquire::Acquired) => {}
            Ok(LeaseAcquire::Busy) => {
                run.finish();
                self.active_runs.remove_if(&map_key, |_, e| e.run_id == run.run_id);
                return Err(AppError::RunConflict);
            }
            Err(err) => {
                run.finish();
                self.active_runs.remove_if(&map_key, |_, e| e.run_id == run.run_id);
                return Err(err);
            }
        }

        if let Some(ref key) = idempotency_key
            && let Err(err) = params
                .store
                .record_idempotency(&params.session_id, key, &run.run_id, params.initial_seq)
                .await
        {
            let _ = params.store.release_run(&params.session_id, &run.run_id).await;
            run.finish();
            self.active_runs.remove_if(&map_key, |_, e| e.run_id == run.run_id);
            return Err(err);
        }

        let ack = StartTurnResponse {
            run_id: run.run_id.clone(),
            base_seq: params.initial_seq,
        };
        self.spawn_turn_task(params, run);
        Ok(ack)
    }

    fn spawn_turn_task(&self, params: StartTurnParams, run: Arc<LiveRun>) {
        let sup = self.clone();
        let runs_map = self.active_runs.clone();
        let map_key = (params.user_id.clone(), params.session_id.clone());

        tokio::spawn(async move {
            let user_id = params.user_id.clone();
            let session_id = params.session_id.clone();
            let current_title = Arc::new(RwLock::new(params.existing_title.clone()));
            let mut heartbeat = HeartbeatGuard::spawn(params.store.clone(), session_id.clone(), run.clone());

            let cleanup = || {
                let runs_map = runs_map.clone();
                let key = map_key.clone();
                let rid = run.run_id.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(config::FINISHED_RUN_TTL_SECS)).await;
                    runs_map.remove_if(&key, |_, e| e.run_id == rid);
                });
            };

            macro_rules! fail_early {
                ($msg:expr, $cancelled:expr) => {{
                    heartbeat.shutdown().await;
                    let msg: String = $msg;
                    let err_opt = (!$cancelled).then_some(msg.clone());
                    run.on_run_ended_uncommitted($cancelled, err_opt.clone());
                    let saved = if let Ok(mut conv) = params.store.load_conversation(&session_id).await {
                        if conv.turns().next_back().is_none_or(|(_, r)| r.end.is_some()) {
                            conv.open_turn();
                        }
                        if $cancelled {
                            let at = conv.entries().next_back().map(|e| e.id);
                            conv.end_turn(TurnEnd::Stopped {
                                by: Some(StopCause::User),
                                at,
                                calls: Vec::new(),
                            });
                        } else {
                            conv.end_turn(TurnEnd::Failed { why: msg.clone() });
                        }
                        params.store.save_conversation(&session_id, &mut conv).await.ok().map(|seq| {
                            let (_, msgs) = crate::projection::project_after(&conv, params.initial_seq);
                            (seq, msgs)
                        })
                    } else {
                        None
                    };
                    let _ = params.store.release_run(&session_id, &run.run_id).await;
                    let latest_title = current_title.read().await.clone();
                    match saved {
                        Some((seq, msgs)) => {
                            run.mark_committed(seq, msgs, None);
                            params
                                .callbacks
                                .on_session_changed(&session_id, false, latest_title, seq)
                                .await;
                        }
                        None => {
                            run.mark_save_failed(msg);
                            params
                                .callbacks
                                .on_session_changed(&session_id, false, latest_title, params.initial_seq)
                                .await;
                        }
                    }
                    cleanup();
                    return;
                }};
            }

            let summary_model = match params.llm.summary_model() {
                Ok(m) => m,
                Err(e) => fail_early!(e.to_string(), false),
            };

            if params.existing_title.as_deref().is_none_or(|t| t.trim().is_empty())
                && !params.prompt.trim().is_empty()
            {
                let title_model = summary_model.clone();
                let store = params.store.clone();
                let cb = params.callbacks.clone();
                let sup_title = sup.clone();
                let title_slot = current_title.clone();
                let uid = user_id.clone();
                let sid = session_id.clone();
                let prompt = params.prompt.clone();
                tokio::spawn(async move {
                    let title = match generate_title(&title_model, &prompt).await {
                        Ok(title) => title,
                        Err(error) => {
                            tracing::warn!(session = %sid, %error, "title generation failed");
                            return;
                        }
                    };
                    let trimmed = title.trim();
                    if trimmed.is_empty() {
                        return;
                    }
                    let clipped = crate::util::truncate_chars(trimmed, 120).to_string();
                    match store.set_session_title(&sid, &clipped).await {
                        Ok(()) => {
                            *title_slot.write().await = Some(clipped.clone());
                            let last_seq = store.latest_seq(&sid).await.unwrap_or(0);
                            cb.on_title_generated(&sid, clipped, last_seq, sup_title.is_running(&uid, &sid)).await;
                        }
                        Err(error) => {
                            tracing::warn!(session = %sid, %error, "failed to persist generated title");
                        }
                    }
                });
            }

            let mcp_fut = {
                let llm = params.llm.clone();
                let platform = params.platform.clone();
                async move {
                    let endpoints = llm.mcp_endpoints(platform.as_deref()).await?;
                    connect_mcp_endpoints(endpoints).await
                }
            };
            let (resolved_res, mcp_res, chat_res) = tokio::join!(
                params.runtime.resolve(),
                mcp_fut,
                ChatRun::begin(RunParams {
                    session_id: &session_id,
                    run_id: &run.run_id,
                    store: params.store.clone(),
                    summary_model,
                    callbacks: params.callbacks.clone(),
                    live_run: Some(run.clone()),
                    model: &params.model,
                    cancel: run.cancel.clone(),
                }),
            );

            if run.cancel.is_cancelled() {
                fail_early!("cancelled".to_string(), true);
            }

            let resolved = match resolved_res {
                Ok(r) => r,
                Err(e) => fail_early!(e.to_string(), false),
            };
            let (connector_tools, mcp_keep_alive) = match mcp_res {
                Ok(m) => m,
                Err(e) => fail_early!(e.to_string(), false),
            };
            let chat = match chat_res {
                Ok(c) => c,
                Err(e) => fail_early!(e.to_string(), false),
            };
            let client = match params.llm.chat_client() {
                Ok(c) => c,
                Err(e) => fail_early!(e.to_string(), false),
            };
            let built = match build_user_message(
                &resolved.workspace,
                resolved.root.as_deref(),
                &params.effective_prompt,
                &resolved.attachments,
                params.model.supports_images,
                false,
            )
            .await
            {
                Ok(b) => b,
                Err(e) => fail_early!(e, false),
            };

            if run.cancel.is_cancelled() {
                fail_early!("cancelled".to_string(), true);
            }

            let tools_ctx = ToolContext::new(
                resolved.workspace.clone(),
                resolved.root.clone(),
                resolved.remote_shell.clone(),
            );
            let built_agent = build_agent(AgentInputs {
                client: &client,
                session_id: &session_id,
                model: &params.model,
                tools: &tools_ctx,
                workspace: params.workspace_display.as_deref(),
                environment_note: params.environment_note.as_deref(),
                connector_tools,
                thinking_effort: params.thinking_effort,
            })
            .await;
            chat.set_overhead_tokens(built_agent.overhead_tokens).await;

            if !built.notes.is_empty() {
                run.set_notice(Some(built.notes.join("\n")));
            }

            let base_seq = match chat.persist_user_message(&built).await {
                Ok(seq) => seq,
                Err(e) => fail_early!(e.to_string(), false),
            };
            run.set_base_seq(base_seq);

            let title_now = current_title.read().await.clone();
            params
                .callbacks
                .on_session_changed(&session_id, true, title_now, base_seq)
                .await;

            let _keep = (resolved.keep_alive, mcp_keep_alive);
            let prompt_msg = built.message.clone();

            let result = run_chat(built_agent.agent, &chat, built).await;

            heartbeat.shutdown().await;

            let final_title = current_title.read().await.clone();
            match chat.finish(&prompt_msg, result).await {
                Ok(fin) => {
                    if !fin.run_released
                        && let Err(error) = params.store.release_run(&session_id, &run.run_id).await
                    {
                        tracing::warn!(session = %session_id, %error, "failed to release run");
                    }
                    let final_seq = fin.last_seq.max(base_seq);
                    run.mark_committed(final_seq, fin.messages, fin.usage);
                    params
                        .callbacks
                        .on_session_changed(&session_id, false, final_title, final_seq)
                        .await;
                }
                Err(error) => {
                    tracing::error!(session = %session_id, error = %error, "failed to save conversation");
                    if let Err(rel_err) = params.store.release_run(&session_id, &run.run_id).await {
                        tracing::warn!(session = %session_id, error = %rel_err, "failed to release run");
                    }
                    run.mark_save_failed(
                        "Failed to save conversation; your reply could not be persisted.".to_string(),
                    );
                    let seq = chat.last_committed_seq().max(base_seq);
                    params
                        .callbacks
                        .on_session_changed(&session_id, false, final_title, seq)
                        .await;
                }
            }
            cleanup();
        });
    }
}
