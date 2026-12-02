use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use dashmap::mapref::entry::Entry;
use dashmap::DashMap;
use orch_protocol::events::SessionStreamEvent;
use orch_protocol::models::StartTurnResponse;
use rig::tool::DynamicTool;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::config;
use crate::error::{AppError, AppResult};
use crate::events::{ChatEvent, EventSink};
use crate::llm::{
    build_agent, build_user_message, run_chat, AgentInputs, ChatRun, Effort, RunOutcome, RunParams,
};
use crate::models::ModelInfo;
use crate::persistence::AttachmentRef;
use crate::skills::load_embedded_skills;
use crate::tools::ToolContext;
use crate::traits::{LeaseAcquire, LeaseBeat, LlmProvider, SessionStore, WorkspaceRuntime};
use crate::turn::live_run::{spawn_session_stream, LiveRun};

#[async_trait]
pub trait TurnCallbacks: Send + Sync {
    async fn on_file_written(&self, _path: &str) {}
    async fn on_session_changed(&self, _session_id: &str, _running: bool, _title: Option<String>, _last_seq: i64) {}
    async fn on_title_generated(&self, _session_id: &str, _title: String, _last_seq: i64, _running: bool) {}
}

pub struct NoopCallbacks;
#[async_trait]
impl TurnCallbacks for NoopCallbacks {}

pub struct ResolvedTurnRuntime {
    pub ops: Arc<dyn WorkspaceRuntime>,
    pub attachments: Vec<AttachmentRef>,
    pub connector_tools: Vec<DynamicTool>,
    pub keep_alive: Option<Arc<dyn std::any::Any + Send + Sync>>,
}

#[async_trait]
pub trait TurnRuntimeResolver: Send + Sync {
    async fn resolve(&self) -> AppResult<ResolvedTurnRuntime>;
}

struct LiveEventSink {
    run: Arc<LiveRun>,
    callbacks: Arc<dyn TurnCallbacks>,
}

impl EventSink for LiveEventSink {
    fn send(&self, event: ChatEvent) {
        if let ChatEvent::FileWritten { ref path } = event {
            let cb = self.callbacks.clone();
            let p = path.clone();
            tokio::spawn(async move { cb.on_file_written(&p).await });
        }
        self.run.push_event(event);
    }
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
                            beat = store.heartbeat(&session_id, &run.run_id) => match beat {
                                Ok(LeaseBeat::Lost) | Ok(LeaseBeat::Alive { cancel_requested: true }) => {
                                    run.cancel.cancel();
                                    return;
                                }
                                Ok(LeaseBeat::Alive { cancel_requested: false }) => {}
                                Err(error) => tracing::warn!(session = %session_id, %error, "heartbeat failed"),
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
    pub session_id: String,
    pub initial_seq: i64,
    pub existing_title: Option<String>,
    pub prompt: String,
    pub effective_prompt: String,
    pub model: ModelInfo,
    pub thinking_effort: Effort,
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
    active_runs: Arc<DashMap<String, Arc<LiveRun>>>,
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

    pub fn active_run(&self, session_id: &str) -> Option<Arc<LiveRun>> {
        self.active_runs.get(session_id).map(|e| e.value().clone())
    }

    pub fn is_running(&self, session_id: &str) -> bool {
        self.active_runs.get(session_id).is_some_and(|r| !r.is_finished())
    }

    pub fn cancel(&self, session_id: &str) -> bool {
        if let Some(run) = self.active_runs.get(session_id).map(|e| e.value().clone()).filter(|r| !r.is_finished()) {
            run.cancel.cancel();
            true
        } else {
            false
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
        session_id: String,
        after_seq: i64,
    ) -> mpsc::Receiver<SessionStreamEvent> {
        let live = self.active_run(&session_id);
        spawn_session_stream(store, live, self.shutdown.clone(), session_id, after_seq)
    }

    pub async fn start_turn(&self, params: StartTurnParams) -> AppResult<StartTurnResponse> {
        let idempotency_key = params
            .idempotency_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let run = LiveRun::new(
            uuid::Uuid::new_v4().to_string(),
            params.initial_seq,
            idempotency_key.clone(),
        );

        let existing = match self.active_runs.entry(params.session_id.clone()) {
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

        if matches!(
            params.store.acquire_run(&params.session_id, &run.run_id).await?,
            LeaseAcquire::Busy
        ) {
            run.finish();
            self.active_runs
                .remove_if(&params.session_id, |_, e| e.run_id == run.run_id);
            return Err(AppError::RunConflict);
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

        tokio::spawn(async move {
            let session_id = params.session_id.clone();
            let mut heartbeat = HeartbeatGuard::spawn(params.store.clone(), session_id.clone(), run.clone());
            let event_sink: Arc<dyn EventSink> = Arc::new(LiveEventSink {
                run: run.clone(),
                callbacks: params.callbacks.clone(),
            });

            macro_rules! fail_early {
                ($msg:expr) => {{
                    heartbeat.shutdown().await;
                    event_sink.send(ChatEvent::error($msg));
                    event_sink.send(ChatEvent::Done);
                    let _ = params.store.release_run(&session_id, &run.run_id).await;
                    let latest = params.store.latest_seq(&session_id).await.unwrap_or(params.initial_seq);
                    run.mark_committed(latest);
                    params
                        .callbacks
                        .on_session_changed(&session_id, false, params.existing_title.clone(), latest)
                        .await;
                    let rid = run.run_id.clone();
                    tokio::spawn(async move {
                        tokio::time::sleep(Duration::from_secs(config::FINISHED_RUN_TTL_SECS)).await;
                        runs_map.remove_if(&session_id, |_, e| e.run_id == rid);
                    });
                    return;
                }};
            }

            if params.existing_title.as_deref().is_none_or(|t| t.trim().is_empty())
                && !params.prompt.trim().is_empty()
            {
                let llm = params.llm.clone();
                let store = params.store.clone();
                let cb = params.callbacks.clone();
                let sup_title = sup.clone();
                let sid = session_id.clone();
                let prompt = params.prompt.clone();
                tokio::spawn(async move {
                    let Ok(title) = llm.generate_title(&prompt).await else { return };
                    let trimmed = title.trim();
                    if trimmed.is_empty() {
                        return;
                    }
                    let clipped = crate::util::truncate_chars(trimmed, 120).to_string();
                    if store.set_session_title(&sid, &clipped).await.is_ok() {
                        let last_seq = store.latest_seq(&sid).await.unwrap_or(0);
                        cb.on_title_generated(&sid, clipped, last_seq, sup_title.is_running(&sid)).await;
                    }
                });
            }

            let (resolved_res, chat_res) = tokio::join!(
                params.runtime.resolve(),
                ChatRun::begin(RunParams {
                    session_id: &session_id,
                    run_id: &run.run_id,
                    store: params.store.clone(),
                    summarizer: params.llm.summarizer(),
                    event_sink: event_sink.clone(),
                    live_run: Some(run.clone()),
                    model: &params.model,
                    cancel: run.cancel.clone(),
                }),
            );

            let resolved = match resolved_res {
                Ok(r) => r,
                Err(e) => fail_early!(e.to_string()),
            };
            let chat = match chat_res {
                Ok(c) => c,
                Err(e) => fail_early!(e.to_string()),
            };
            let client = match params.llm.chat_client() {
                Ok(c) => c,
                Err(e) => fail_early!(e.to_string()),
            };
            let built = match build_user_message(
                resolved.ops.as_ref(),
                &params.effective_prompt,
                &resolved.attachments,
                params.model.supports_images(),
            )
            .await
            {
                Ok(b) => b,
                Err(e) => fail_early!(e),
            };

            let tools_ctx = ToolContext {
                ops: resolved.ops.clone(),
                web_search: params.llm.web_search(),
                event_sink: event_sink.clone(),
                run_id: run.run_id.clone(),
                supports_images: params.model.supports_images(),
            };
            let agent = build_agent(AgentInputs {
                client: &client,
                model: &params.model,
                tools: &tools_ctx,
                workspace: params.workspace_display.as_deref(),
                environment_note: params.environment_note.as_deref(),
                connector_tools: resolved.connector_tools,
                thinking_effort: params.thinking_effort,
                skills: load_embedded_skills(),
            })
            .await;

            if !built.notes.is_empty() {
                event_sink.send(ChatEvent::notice(built.notes.join("\n")));
            }

            let base_seq = match chat.persist_user_event(&built.history_event).await {
                Ok(seq) => seq,
                Err(e) => fail_early!(e.to_string()),
            };
            run.set_base_seq(base_seq);

            params
                .callbacks
                .on_session_changed(&session_id, true, params.existing_title.clone(), base_seq)
                .await;

            let _keep = resolved.keep_alive;
            let prompt_msg = built.message.clone();

            let cancel_ops = resolved.ops.clone();
            let cancel_run_id = run.run_id.clone();
            let cancel_tok = run.cancel.clone();
            let cancel_watcher = tokio::spawn(async move {
                cancel_tok.cancelled().await;
                cancel_ops.cancel_run_commands(&cancel_run_id).await;
            });

            let result = run_chat(agent, &chat, built).await;
            let outcome = result.outcome.clone();

            cancel_watcher.abort();
            resolved.ops.cleanup_foreground_commands(&run.run_id).await;
            heartbeat.shutdown().await;

            let (final_seq, run_released) = match chat.finish(&prompt_msg, result).await {
                Ok(fin) => (fin.last_seq.max(base_seq), fin.run_released),
                Err(error) => {
                    tracing::error!(session = %session_id, error = %error, "failed to save conversation");
                    (chat.last_committed_seq().max(base_seq), false)
                }
            };

            match outcome {
                RunOutcome::Completed => {}
                RunOutcome::Cancelled => event_sink.send(ChatEvent::Cancelled),
                RunOutcome::Failed(msg) => event_sink.send(ChatEvent::error(msg)),
            }
            event_sink.send(ChatEvent::Done);

            if !run_released
                && let Err(error) = params.store.release_run(&session_id, &run.run_id).await
            {
                tracing::warn!(session = %session_id, %error, "failed to release run");
            }

            run.mark_committed(final_seq);
            params
                .callbacks
                .on_session_changed(&session_id, false, params.existing_title, final_seq)
                .await;

            let rid = run.run_id.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(config::FINISHED_RUN_TTL_SECS)).await;
                runs_map.remove_if(&session_id, |_, e| e.run_id == rid);
            });
        });
    }
}
