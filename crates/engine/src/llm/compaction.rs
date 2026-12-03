use std::collections::BTreeSet;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;

use rig::agent::{
    AgentHook, CompletionCallAction, CompletionCallEvent, HookContext, ModelTurnAction,
    ModelTurnFinished, RequestPatch, RunSettled,
};
use rig::catalog::ModelSpec;
use rig::completion::{CompletionRequest, Message};
use rig::conversation::{Conversation, Halt};
use rig::message::UserContent;
use rig::providers::registry::ProviderId;
use rig_memory::{
    apply_summary, estimate_tokens, merge_split_turn, no_history, prepare_compaction,
    summary_request, turn_prefix_request, FileLists, SummaryState,
};
use tokio::sync::Mutex;

use crate::config;
use crate::error::AppResult;
use crate::events::{ChatEvent, EventSink, TurnUsage};
use crate::models::ModelInfo;
use crate::persistence::{CommitAck, CompactionCommit, SessionSnapshot, StepCommit};
use crate::session;
use crate::traits::{SessionStore, SummarizerBackend};
use crate::turn::live_run::LiveRun;
use crate::turn::recorder::{emit_all, TurnRecorder};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunOutcome {
    Completed,
    Cancelled,
    Failed(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FinishAck {
    pub last_seq: i64,
    pub run_released: bool,
}

pub struct RunResult {
    pub records: Vec<ChatEvent>,
    pub outcome: RunOutcome,
    pub partial_text: String,
    pub final_messages: Option<Vec<Message>>,
    pub pending_usage: Option<TurnUsage>,
    pub overflowed: bool,
}

struct Anchor {
    tokens: u64,
    covered: usize,
}

pub struct RunCursor {
    pub model_history: Conversation,
    pub initial_len: usize,
    pub canonical_synced: usize,
    pub run_messages_synced: usize,
    pub pending_messages: Vec<Message>,
    pub context_tokens: u64,
    pub rev: u64,
    anchor: Option<Anchor>,
    pub compactions: u32,
    cooldown: Option<usize>,
    pub dirty: bool,
}

impl RunCursor {
    pub fn from_snapshot(snapshot: SessionSnapshot) -> Self {
        let len = snapshot.conversation.messages().len();
        Self {
            anchor: (snapshot.context_tokens > 0 && len > 0)
                .then_some(Anchor { tokens: snapshot.context_tokens, covered: len }),
            model_history: snapshot.conversation,
            initial_len: len,
            canonical_synced: len,
            run_messages_synced: 0,
            pending_messages: Vec::new(),
            context_tokens: snapshot.context_tokens,
            rev: snapshot.rev,
            compactions: 0,
            cooldown: None,
            dirty: false,
        }
    }

    pub fn mirror_completion_call(&mut self, history: &[Arc<Message>], prompt: &Message) {
        let mut fresh = Vec::new();
        if history.len() > self.canonical_synced {
            let added = history.len() - self.canonical_synced;
            for msg in &history[self.canonical_synced..] {
                fresh.push(msg.clone());
                self.pending_messages.push((**msg).clone());
            }
            self.canonical_synced = history.len();
            self.run_messages_synced += added;
        }
        if self.canonical_synced <= history.len() {
            fresh.push(Arc::new(prompt.clone()));
            self.pending_messages.push(prompt.clone());
            self.canonical_synced = history.len() + 1;
            self.run_messages_synced += 1;
        }
        if !fresh.is_empty() {
            self.model_history.extend(fresh);
            self.dirty = true;
        }
    }

    pub fn adopt_run_messages(&mut self, run_messages: impl IntoIterator<Item = Message>) {
        let skip = self.run_messages_synced;
        let mut adopted_count = 0usize;
        let mut fresh = Vec::new();
        for (idx, msg) in run_messages.into_iter().enumerate() {
            adopted_count = idx + 1;
            if idx >= skip {
                self.pending_messages.push(msg.clone());
                fresh.push(Arc::new(msg));
            }
        }
        if !fresh.is_empty() {
            self.model_history.extend(fresh);
            self.dirty = true;
        }
        self.run_messages_synced = self.run_messages_synced.max(adopted_count);
        self.canonical_synced = self.model_history.messages().len();
    }

    pub fn next_request_estimate(&self) -> u64 {
        let messages = self.model_history.messages();
        match &self.anchor {
            Some(anchor) if anchor.covered <= messages.len() => anchor
                .tokens
                .saturating_add(estimate_tokens(messages.get(anchor.covered..).unwrap_or_default())),
            _ => config::PREAMBLE_TOKEN_RESERVE.saturating_add(estimate_tokens(messages)),
        }
    }

    pub fn may_compact(&self) -> bool {
        self.cooldown.is_none_or(|until| self.model_history.messages().len() > until)
    }

    pub fn back_off(&mut self, messages: usize) {
        self.cooldown = Some(self.model_history.messages().len() + messages);
    }

    pub fn snapshot(&self) -> SessionSnapshot {
        SessionSnapshot {
            conversation: self.model_history.clone(),
            context_tokens: self.context_tokens,
            rev: self.rev,
        }
    }
}

pub struct RunDeps {
    pub session_id: String,
    pub run_id: String,
    pub store: Arc<dyn SessionStore>,
    pub summarizer: Arc<dyn SummarizerBackend>,
    pub event_sink: Arc<dyn EventSink>,
    pub live_run: Option<Arc<LiveRun>>,
    pub spec: Option<ModelSpec>,
    pub compaction_trigger: u64,
    pub cancel: tokio_util::sync::CancellationToken,
    pub recorder: Arc<parking_lot::Mutex<TurnRecorder>>,
    pub last_committed_seq: AtomicI64,
}

pub struct RunParams<'a> {
    pub session_id: &'a str,
    pub run_id: &'a str,
    pub store: Arc<dyn SessionStore>,
    pub summarizer: Arc<dyn SummarizerBackend>,
    pub event_sink: Arc<dyn EventSink>,
    pub live_run: Option<Arc<LiveRun>>,
    pub model: &'a ModelInfo,
    pub cancel: tokio_util::sync::CancellationToken,
}

fn model_spec(model: &ModelInfo) -> Option<ModelSpec> {
    let provider = ProviderId::catalog(rig::providers::openai::PROVIDER_NAME)?;
    let mut spec = ModelSpec::new(provider, model.id.clone()).with_tools(true);
    spec.input.image = model.supports_images();
    if model.context_window > 0 {
        spec = spec.with_context_window(u32::try_from(model.context_window).unwrap_or(u32::MAX));
    }
    if model.max_tokens > 0 {
        spec = spec.with_max_output_tokens(u32::try_from(model.max_tokens).unwrap_or(u32::MAX));
    }
    Some(spec)
}

fn merge_tracked_files(base: FileLists, previous: Option<&SummaryState>, messages: &[Arc<Message>]) -> FileLists {
    let mut read: BTreeSet<String> = base.read_files.into_iter().collect();
    let mut modified: BTreeSet<String> = base.modified_files.into_iter().collect();
    if let Some(prev) = previous {
        read.extend(prev.read_files.iter().cloned());
        modified.extend(prev.modified_files.iter().cloned());
    }
    for msg in messages {
        let Message::Assistant(reply) = &**msg else { continue };
        for call in reply.tool_calls() {
            let Some((key, is_write)) = (match call.function.name.as_str() {
                "view_file" => Some(("AbsolutePath", false)),
                "write_to_file" | "replace_file_content" => Some(("TargetFile", true)),
                _ => None,
            }) else {
                continue;
            };
            let Some(path) = call
                .function
                .arguments
                .get(key)
                .and_then(|v| v.as_str())
                .filter(|p| !p.is_empty() && !p.contains('\n'))
            else {
                continue;
            };
            if is_write {
                modified.insert(path.to_string());
            } else {
                read.insert(path.to_string());
            }
        }
    }
    read.retain(|p| !modified.contains(p));
    FileLists {
        read_files: read.into_iter().collect(),
        modified_files: modified.into_iter().collect(),
    }
}

fn request_text(history: &[Arc<Message>]) -> String {
    history
        .iter()
        .filter_map(|message| match &**message {
            Message::User { content } => Some(
                content
                    .iter()
                    .filter_map(|part| match part {
                        UserContent::Text(t) => Some(t.text.as_str()),
                        _ => None,
                    })
                    .collect::<Vec<_>>()
                    .join("\n\n"),
            ),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

pub struct ChatRun {
    pub shared: Arc<Mutex<RunCursor>>,
    pub deps: Arc<RunDeps>,
    user_persisted: Mutex<Option<i64>>,
}

impl ChatRun {
    pub async fn begin(params: RunParams<'_>) -> AppResult<Self> {
        let snapshot = params.store.load_snapshot(params.session_id).await?;
        let deps = Arc::new(RunDeps {
            session_id: params.session_id.to_string(),
            run_id: params.run_id.to_string(),
            store: params.store,
            summarizer: params.summarizer,
            event_sink: params.event_sink,
            live_run: params.live_run,
            spec: model_spec(params.model),
            compaction_trigger: config::compaction_trigger_tokens(params.model.context_window),
            cancel: params.cancel,
            recorder: Arc::new(parking_lot::Mutex::new(TurnRecorder::new())),
            last_committed_seq: AtomicI64::new(0),
        });
        Ok(Self {
            shared: Arc::new(Mutex::new(RunCursor::from_snapshot(snapshot))),
            deps,
            user_persisted: Mutex::new(None),
        })
    }

    pub fn last_committed_seq(&self) -> i64 {
        self.deps.last_committed_seq.load(Ordering::Acquire)
    }

    pub async fn record_step_ack(&self, ack: CommitAck, events: Vec<ChatEvent>) {
        self.shared.lock().await.rev = ack.rev;
        self.deps.last_committed_seq.fetch_max(ack.last_seq, Ordering::AcqRel);
        if let Some(ref live) = self.deps.live_run {
            live.record_committed_entries(ack.first_seq, events);
        }
    }

    pub async fn persist_user_event(&self, event: &ChatEvent) -> AppResult<i64> {
        let mut persisted = self.user_persisted.lock().await;
        if let Some(seq) = *persisted {
            return Ok(seq);
        }
        let events_for_live = self.deps.live_run.as_ref().map(|_| vec![event.clone()]);
        let ack = self
            .deps
            .store
            .commit_step(
                &self.deps.session_id,
                StepCommit {
                    idempotency_key: Some(format!("{}:user", self.deps.run_id)),
                    events: vec![event.clone()],
                    ..Default::default()
                },
            )
            .await?;
        self.record_step_ack(ack, events_for_live.unwrap_or_default()).await;
        *persisted = Some(ack.last_seq);
        Ok(ack.last_seq)
    }

    pub async fn history(&self) -> Vec<Message> {
        self.shared
            .lock()
            .await
            .model_history
            .messages()
            .iter()
            .map(|m| (**m).clone())
            .collect()
    }

    pub fn hook(&self) -> SessionHook {
        SessionHook { shared: self.shared.clone(), deps: self.deps.clone() }
    }

    pub async fn finish(&self, prompt: &Message, mut result: RunResult) -> AppResult<FinishAck> {
        let (commit, event_count) = {
            let mut cursor = self.shared.lock().await;
            if let Some(messages) = result.final_messages.take() {
                cursor.adopt_run_messages(messages);
            }
            if result.outcome != RunOutcome::Completed && cursor.run_messages_synced == 0 {
                cursor.model_history.extend([prompt.clone()]);
                cursor.pending_messages.push(prompt.clone());
                cursor.canonical_synced = cursor.model_history.messages().len();
                cursor.run_messages_synced = 1;
                cursor.dirty = true;
            }
            match &result.outcome {
                RunOutcome::Completed => {}
                RunOutcome::Cancelled => {
                    let partial = result.partial_text.trim();
                    if partial.is_empty() {
                        cursor.model_history.halt(Halt::Stopped);
                    } else {
                        let msg = Message::assistant(format!("{partial}\n\n_Stopped before completion._"));
                        cursor.model_history.extend([msg.clone()]);
                        cursor.pending_messages.push(msg);
                    }
                    cursor.dirty = true;
                }
                RunOutcome::Failed(reason) => {
                    let ends_with_reply = matches!(
                        cursor.model_history.messages().last().map(|m| &**m),
                        Some(Message::Assistant(_))
                    );
                    if !ends_with_reply {
                        let partial = result.partial_text.trim();
                        let note = if partial.is_empty() {
                            format!("_Run failed: {reason}_")
                        } else {
                            format!("{partial}\n\n_Run failed: {reason}_")
                        };
                        let msg = Message::assistant(note);
                        cursor.model_history.extend([msg.clone()]);
                        cursor.pending_messages.push(msg);
                        cursor.dirty = true;
                    }
                }
            }
            if result.overflowed {
                cursor.context_tokens = self.deps.compaction_trigger;
                cursor.dirty = true;
            }
            let event_count = result.records.len();
            let usage = result.pending_usage.take();
            let context_tokens = result
                .overflowed
                .then_some(self.deps.compaction_trigger)
                .or_else(|| usage.map(|u| u.context_tokens));
            let snapshot = cursor.dirty.then(|| cursor.snapshot());
            let appended_messages = if snapshot.is_some() {
                cursor.pending_messages.clear();
                Vec::new()
            } else {
                std::mem::take(&mut cursor.pending_messages)
            };
            let commit = StepCommit {
                idempotency_key: Some(format!("{}:finish", self.deps.run_id)),
                events: result.records,
                usage,
                context_tokens,
                appended_messages,
                snapshot,
                release_run_id: Some(self.deps.run_id.clone()),
            };
            (commit, event_count)
        };
        if commit.events.is_empty()
            && commit.snapshot.is_none()
            && commit.context_tokens.is_none()
            && commit.usage.is_none()
            && commit.appended_messages.is_empty()
        {
            return Ok(FinishAck {
                last_seq: self.last_committed_seq(),
                run_released: false,
            });
        }
        let events_for_live = self.deps.live_run.as_ref().map(|_| commit.events.clone());
        let ack = self.deps.store.commit_step(&self.deps.session_id, commit).await?;
        self.deps.recorder.lock().ack_completed(event_count);
        let mut cursor = self.shared.lock().await;
        cursor.rev = ack.rev;
        cursor.dirty = false;
        drop(cursor);
        self.deps.last_committed_seq.fetch_max(ack.last_seq, Ordering::AcqRel);
        if let Some(ref live) = self.deps.live_run {
            live.record_committed_entries(ack.first_seq, events_for_live.unwrap_or_default());
        }
        Ok(FinishAck {
            last_seq: ack.last_seq,
            run_released: true,
        })
    }
}

pub struct SessionHook {
    shared: Arc<Mutex<RunCursor>>,
    deps: Arc<RunDeps>,
}

impl SessionHook {
    async fn run_summary_request(&self, request: CompletionRequest) -> Option<Result<String, String>> {
        let system = request.system_instructions().unwrap_or_default().to_string();
        let prompt = request_text(&request.chat_history);
        let max_tokens = request
            .max_tokens
            .unwrap_or(config::COMPACTION_SUMMARY_TOKENS)
            .min(config::COMPACTION_SUMMARY_TOKENS);
        tokio::select! {
            biased;
            _ = self.deps.cancel.cancelled() => None,
            result = self.deps.summarizer.summarize(&system, &prompt, max_tokens) => Some(result.map_err(|e| e.to_string())),
        }
    }

    async fn compact(&self, cursor: &mut RunCursor) {
        let deps = &self.deps;
        let Some(spec) = deps.spec.as_ref() else {
            cursor.back_off(8);
            return;
        };
        let Some(plan) = prepare_compaction(
            &cursor.model_history,
            config::COMPACTION_KEEP_RECENT_TOKENS as u64,
            false,
        ) else {
            cursor.back_off(6);
            return;
        };
        deps.event_sink.send(ChatEvent::notice("Compacting…"));
        let outcome: Option<Result<String, String>> = async {
            let history_summary = if plan.to_summarize.is_empty() {
                no_history(plan.previous.as_ref())
            } else {
                let req = match summary_request(&plan.to_summarize, (plan.previous.as_ref(), ""), spec, None) {
                    Ok(r) => r,
                    Err(e) => return Some(Err(format!("compaction request invalid: {e}"))),
                };
                match self.run_summary_request(req).await? {
                    Ok(t) if !t.trim().is_empty() => t.trim().to_string(),
                    Ok(_) => return Some(Err("compaction produced an empty summary".to_string())),
                    Err(e) => return Some(Err(e)),
                }
            };
            if plan.turn_prefix.is_empty() {
                return Some(Ok(history_summary));
            }
            let prefix_req = match turn_prefix_request(&plan.turn_prefix, "", spec, None) {
                Ok(r) => r,
                Err(e) => return Some(Err(format!("turn-prefix request invalid: {e}"))),
            };
            match self.run_summary_request(prefix_req).await? {
                Ok(p) if !p.trim().is_empty() => Some(Ok(merge_split_turn(&history_summary, p.trim()))),
                Ok(_) => Some(Err("turn-prefix compaction produced an empty summary".to_string())),
                Err(e) => Some(Err(e)),
            }
        }
        .await;
        deps.event_sink.send(ChatEvent::notice(String::new()));
        let summary = match outcome {
            None => return,
            Some(Ok(text)) => text,
            Some(Err(error)) => {
                tracing::error!(error = %error, "conversation compaction summary failed");
                cursor.back_off(6);
                return;
            }
        };
        let summarized_slice: Vec<Arc<Message>> =
            plan.to_summarize.iter().chain(plan.turn_prefix.iter()).cloned().collect();
        let files = merge_tracked_files(plan.files, plan.previous.as_ref(), &summarized_slice);
        let next_state = SummaryState {
            summary,
            read_files: files.read_files,
            modified_files: files.modified_files,
        };
        let replaced = session::replaced_message_count(&cursor.model_history, plan.replaces.len());
        let mut next_conv = cursor.model_history.clone();
        if apply_summary(&mut next_conv, &plan.replaces, &next_state).is_none() {
            cursor.back_off(6);
            return;
        }
        let tokens_after = config::PREAMBLE_TOKEN_RESERVE.saturating_add(estimate_tokens(next_conv.messages()));
        let expected_rev = cursor.rev;
        let compaction_id = format!("c-{}", uuid::Uuid::new_v4().simple());
        let (live, records) = deps.recorder.lock().close_for_compaction(
            compaction_id,
            replaced as u64,
            crate::util::now_ms(),
            tokens_after,
        );
        emit_all(deps.event_sink.as_ref(), live);
        let record_count = records.len();
        let records_for_live = deps.live_run.as_ref().map(|_| records.clone());
        let commit = CompactionCommit {
            expected_rev,
            snapshot: SessionSnapshot {
                conversation: next_conv.clone(),
                context_tokens: tokens_after,
                rev: expected_rev + 1,
            },
            events: records,
            context_tokens: tokens_after,
        };
        match deps.store.commit_compaction(&deps.session_id, commit).await {
            Ok(ack) => {
                deps.recorder.lock().ack_completed(record_count);
                let new_len = next_conv.messages().len();
                cursor.model_history = next_conv;
                cursor.initial_len = new_len;
                cursor.canonical_synced = new_len;
                cursor.pending_messages.clear();
                cursor.compactions += 1;
                cursor.anchor = None;
                cursor.cooldown = None;
                cursor.context_tokens = tokens_after;
                cursor.rev = ack.rev;
                cursor.dirty = false;
                deps.last_committed_seq.fetch_max(ack.last_seq, Ordering::AcqRel);
                if let Some(ref live) = deps.live_run {
                    live.record_committed_entries(ack.first_seq, records_for_live.unwrap_or_default());
                }
            }
            Err(error) => {
                tracing::error!(error = %error, "atomic compaction commit failed");
                cursor.back_off(6);
            }
        }
    }
}

impl AgentHook for SessionHook {
    async fn on_completion_call(&self, _ctx: &HookContext, event: CompletionCallEvent<'_>) -> CompletionCallAction {
        if self.deps.cancel.is_cancelled() {
            return CompletionCallAction::stop("cancelled");
        }
        let mut cursor = self.shared.lock().await;
        cursor.mirror_completion_call(event.history, event.prompt);
        if cursor.next_request_estimate() >= self.deps.compaction_trigger && cursor.may_compact() {
            self.compact(&mut cursor).await;
        }
        if cursor.compactions == 0 {
            return CompletionCallAction::continue_run();
        }
        match cursor.model_history.messages().split_last() {
            Some((_, history)) => CompletionCallAction::patch(RequestPatch::new().history(history.iter().cloned())),
            None => CompletionCallAction::continue_run(),
        }
    }

    async fn on_model_turn_finished(&self, _ctx: &HookContext, event: ModelTurnFinished<'_>) -> ModelTurnAction {
        if let Some(tokens) = event.usage.context_tokens() {
            let mut cursor = self.shared.lock().await;
            let covered = cursor.model_history.messages().len().saturating_add(1);
            cursor.anchor = Some(Anchor { tokens, covered });
            cursor.context_tokens = tokens;
            cursor.dirty = true;
        }
        ModelTurnAction::continue_run()
    }

    async fn on_run_settled(&self, _ctx: &HookContext, event: RunSettled<'_>) {
        if let Some(messages) = event.messages {
            self.shared.lock().await.adopt_run_messages(messages.iter().map(|m| (**m).clone()));
        }
    }
}
