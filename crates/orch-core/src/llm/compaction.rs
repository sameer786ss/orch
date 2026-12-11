use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;

use crate::wire::views::ChatMessageView;
use rig::agent::{
    AgentHook, CompletionCallAction, CompletionCallEvent, HookContext, ModelTurnAction,
    ModelTurnFinished, OutcomeAction, OutcomeEvent, RequestPatch, RunSettled,
};
use rig::catalog::ModelSpec;
use rig::completion::{CompletionRequest, Effort, Message, Reasoning};
use rig::conversation::{Conversation, Halt, MessageId, StopCause, TurnEnd};
use rig::operation::Completion;
use rig::DynModel;
use rig_core::tool::FilesChanged;
use rig_memory::{
    apply_summary, estimate_tokens, merge_split_turn, no_history, prepare_compaction, Anchor,
    SummaryState, summary_request, summary_text, turn_prefix_request, summarized_prefix,
};
use tokio::sync::Mutex;

use crate::config;
use crate::error::AppResult;
use crate::llm::attachments::BuiltUserMessage;
use crate::models::ModelInfo;
use crate::projection::{
    last_seq_of, project_after, set_attachments_aside, set_compaction_aside, set_diffs_aside,
    set_timing_aside, CompactionMetaAside,
};
use crate::traits::SessionStore;
use crate::turn::live_run::LiveRun;
use crate::turn::supervisor::TurnCallbacks;
use crate::wire::events::TurnUsage;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunOutcome {
    Completed,
    Cancelled,
    Failed(String),
}

#[derive(Debug, Clone)]
pub struct FinishAck {
    pub last_seq: i64,
    pub messages: Vec<ChatMessageView>,
    pub usage: Option<TurnUsage>,
}

pub struct RunResult {
    pub outcome: RunOutcome,
    pub partial_text: String,
    pub final_messages: Option<Vec<Message>>,
    pub pending_usage: Option<TurnUsage>,
}

pub struct RunState {
    pub conversation: Conversation,
    pub initial_len: usize,
    pub run_messages_synced: usize,
    pub user_msg_id: Option<MessageId>,
    pub initial_seq: i64,
    pub base_seq: i64,
    pub overhead_tokens: u64,
    pub anchor: Option<Anchor>,
    pub compactions: u32,
    pub cooldown: Option<usize>,
}

impl RunState {
    pub fn from_conversation(conversation: Conversation) -> Self {
        let len = conversation.messages().len();
        let initial_seq = last_seq_of(&conversation);
        Self {
            conversation,
            initial_len: len,
            run_messages_synced: 0,
            user_msg_id: None,
            initial_seq,
            base_seq: initial_seq,
            overhead_tokens: 0,
            anchor: None,
            compactions: 0,
            cooldown: None,
        }
    }

    fn push_messages(&mut self, msgs: impl IntoIterator<Item = Message>) {
        for msg in msgs {
            self.conversation.push(msg);
        }
    }

    pub fn mirror_completion_call(&mut self, history: &[Arc<Message>], prompt: &Message) {
        let conv_len = self.conversation.messages().len();
        let unpatched_synced = self.initial_len + self.run_messages_synced;
        if self.compactions > 0 && history.len() > conv_len && history.len() <= unpatched_synced {
            self.initial_len = conv_len.saturating_sub(self.run_messages_synced);
        }
        let synced_total = self.initial_len + self.run_messages_synced;
        if history.len() > synced_total {
            let extra: Vec<Message> = history[synced_total..].iter().map(|m| (**m).clone()).collect();
            let added = extra.len();
            self.push_messages(extra);
            self.run_messages_synced += added;
        }
        if self.initial_len + self.run_messages_synced == history.len() {
            self.conversation.push(prompt.clone());
            self.run_messages_synced += 1;
        }
    }

    pub fn adopt_run_messages(&mut self, run_messages: impl IntoIterator<Item = Message>) {
        let skip = self.run_messages_synced;
        let mut count = 0usize;
        let mut fresh = Vec::new();
        for (idx, msg) in run_messages.into_iter().enumerate() {
            count = idx + 1;
            if idx >= skip {
                fresh.push(msg);
            }
        }
        if !fresh.is_empty() {
            self.push_messages(fresh);
        }
        self.run_messages_synced = self.run_messages_synced.max(count);
    }

    pub fn next_request_estimate(&self) -> u64 {
        let entries = self.conversation.entries();
        if let Some(anchor) = &self.anchor
            && let Some(tokens) = anchor.usage.context_tokens()
        {
            let tail: Vec<Arc<Message>> = entries
                .filter(|e| e.id > anchor.through)
                .map(|e| Arc::new(e.message.clone()))
                .collect();
            return tokens.saturating_add(estimate_tokens(&tail));
        }
        self.overhead_tokens
            .saturating_add(estimate_tokens(self.conversation.messages()))
    }

    pub fn may_compact(&self) -> bool {
        self.cooldown.is_none_or(|until| self.conversation.messages().len() > until)
    }

    pub fn back_off(&mut self, messages: usize) {
        self.cooldown = Some(self.conversation.messages().len() + messages);
    }
}

pub struct RunDeps {
    pub session_id: String,
    pub store: Arc<dyn SessionStore>,
    pub summary_model: DynModel<Completion>,
    pub callbacks: Arc<dyn TurnCallbacks>,
    pub live_run: Option<Arc<LiveRun>>,
    pub spec: Option<ModelSpec>,
    pub compaction_trigger: u64,
    pub cancel: tokio_util::sync::CancellationToken,
    pub last_committed_seq: AtomicI64,
}

pub struct RunParams<'a> {
    pub session_id: &'a str,
    pub conversation: Conversation,
    pub store: Arc<dyn SessionStore>,
    pub summary_model: DynModel<Completion>,
    pub callbacks: Arc<dyn TurnCallbacks>,
    pub live_run: Option<Arc<LiveRun>>,
    pub model: &'a ModelInfo,
    pub cancel: tokio_util::sync::CancellationToken,
}

pub struct ChatRun {
    pub shared: Arc<Mutex<RunState>>,
    pub deps: Arc<RunDeps>,
}

impl ChatRun {
    pub fn begin(params: RunParams<'_>) -> Self {
        let base_seq = last_seq_of(&params.conversation);
        let deps = Arc::new(RunDeps {
            session_id: params.session_id.to_string(),
            store: params.store,
            summary_model: params.summary_model,
            callbacks: params.callbacks,
            live_run: params.live_run,
            spec: crate::models::utility_model_spec(config::UTILITY_MODEL),
            compaction_trigger: config::compaction_trigger_tokens(params.model.context_window),
            cancel: params.cancel,
            last_committed_seq: AtomicI64::new(base_seq),
        });
        Self {
            shared: Arc::new(Mutex::new(RunState::from_conversation(params.conversation))),
            deps,
        }
    }

    pub async fn set_overhead_tokens(&self, tokens: u64) {
        self.shared.lock().await.overhead_tokens = tokens;
    }

    pub fn last_committed_seq(&self) -> i64 {
        self.deps.last_committed_seq.load(Ordering::Acquire)
    }

    pub async fn persist_user_message(&self, built: &BuiltUserMessage) -> AppResult<i64> {
        let mut state = self.shared.lock().await;
        if state.user_msg_id.is_some() {
            return Ok(state.base_seq);
        }
        let mut next = state.conversation.clone();
        let user_id = next.push(built.message.clone());
        set_attachments_aside(&mut next, user_id, &built.attachments);
        next.open_turn();
        let seq = self.deps.store.save_conversation(&self.deps.session_id, &mut next).await?;
        state.conversation = next;
        state.user_msg_id = Some(user_id);
        state.run_messages_synced = 1;
        state.base_seq = seq;
        self.deps.last_committed_seq.fetch_max(seq, Ordering::AcqRel);
        if let Some(ref live) = self.deps.live_run {
            let (_, committed_msgs) = project_after(&state.conversation, state.initial_seq);
            live.emit_committed(seq, committed_msgs);
        }
        Ok(seq)
    }

    pub async fn input_history(&self) -> Vec<Message> {
        let state = self.shared.lock().await;
        state.conversation.messages()[..state.initial_len]
            .iter()
            .map(|m| (**m).clone())
            .collect()
    }

    pub fn hook(&self) -> SessionHook {
        SessionHook { shared: self.shared.clone(), deps: self.deps.clone() }
    }

    pub async fn finish(&self, prompt: &Message, mut result: RunResult) -> AppResult<FinishAck> {
        let mut state = self.shared.lock().await;
        let initial_seq = state.initial_seq;
        let mut next = state.conversation.clone();
        let mut synced = state.run_messages_synced;

        let mut turn_anchor_id = state.user_msg_id;
        if let Some(messages) = result.final_messages.take() {
            let mut count = 0usize;
            for (idx, msg) in messages.into_iter().enumerate() {
                count = idx + 1;
                if idx >= synced {
                    next.push(msg);
                }
            }
            synced = synced.max(count);
        } else if result.outcome != RunOutcome::Completed && synced == 0 {
            turn_anchor_id = Some(next.push(prompt.clone()));
            next.open_turn();
            synced = 1;
        }

        if next.turns().next_back().is_none_or(|(_, r)| r.end.is_some()) {
            next.open_turn();
        }

        match &result.outcome {
            RunOutcome::Completed => {
                let answer = next
                    .entries()
                    .next_back()
                    .filter(|e| matches!(e.message, Message::Assistant(_)))
                    .map(|e| e.id);
                next.end_turn(TurnEnd::Answered { answer });
            }
            RunOutcome::Cancelled => {
                let partial = result.partial_text.trim();
                let at = if partial.is_empty() {
                    next.halt(Halt::Stopped);
                    next.entries().next_back().map(|e| e.id)
                } else {
                    Some(next.push(Message::assistant(partial.to_string())))
                };
                next.end_turn(TurnEnd::Stopped {
                    by: Some(StopCause::User),
                    at,
                    calls: Vec::new(),
                });
            }
            RunOutcome::Failed(reason) => {
                let ends_with_reply = matches!(
                    next.messages().last().map(|m| &**m),
                    Some(Message::Assistant(_))
                );
                if !ends_with_reply {
                    let partial = result.partial_text.trim();
                    if !partial.is_empty() {
                        next.push(Message::assistant(partial.to_string()));
                    }
                }
                next.end_turn(TurnEnd::Failed { why: reason.clone() });
            }
        }

        let anchor_id = turn_anchor_id.or_else(|| {
            next.entries()
                .rev()
                .find(|e| e.is_request())
                .map(|e| e.id)
        });
        if let (Some(live), Some(anchor)) = (&self.deps.live_run, anchor_id) {
            let timing = live.export_turn_timing();
            set_timing_aside(&mut next, anchor, &timing);
            let diffs = live.export_turn_diffs();
            set_diffs_aside(&mut next, anchor, &diffs);
        }

        let usage = result.pending_usage.take();

        let last_seq = self.deps.store.save_conversation(&self.deps.session_id, &mut next).await?;
        state.conversation = next;
        state.run_messages_synced = synced;
        self.deps.last_committed_seq.fetch_max(last_seq, Ordering::AcqRel);

        if let Some(u) = usage
            && let Err(error) = self.deps.store.record_usage(&self.deps.session_id, u).await
        {
            tracing::error!(session = %self.deps.session_id, %error, "failed to record turn usage");
        }
        let (_, messages) = project_after(&state.conversation, initial_seq);
        if let Some(ref live) = self.deps.live_run {
            live.record_committed_seq(last_seq);
        }
        Ok(FinishAck {
            last_seq,
            messages,
            usage,
        })
    }
}

pub struct SessionHook {
    shared: Arc<Mutex<RunState>>,
    deps: Arc<RunDeps>,
}

impl SessionHook {
    async fn run_summary_request(
        &self,
        mut request: CompletionRequest,
        label: &'static str,
    ) -> Option<Result<String, String>> {
        request.max_tokens = Some(
            request
                .max_tokens
                .unwrap_or(config::COMPACTION_SUMMARY_TOKENS)
                .min(config::COMPACTION_SUMMARY_TOKENS),
        );
        tokio::select! {
            biased;
            _ = self.deps.cancel.cancelled() => None,
            result = self.deps.summary_model.call(request) => Some(
                result
                    .map_err(|e| e.to_string())
                    .and_then(|resp| summary_text(&resp, label).map_err(|e| e.to_string())),
            ),
        }
    }

    async fn compact(&self, state: &mut RunState) {
        let deps = &self.deps;
        let Some(spec) = deps.spec.as_ref() else {
            state.back_off(8);
            return;
        };
        let Some(plan) = prepare_compaction(
            &state.conversation,
            config::COMPACTION_KEEP_RECENT_TOKENS as u64,
            false,
        ) else {
            state.back_off(6);
            return;
        };
        if let Some(ref live) = deps.live_run {
            live.set_notice(Some("Compacting…".to_string()));
        }
        let outcome: Option<Result<String, String>> = async {
            let history_summary = if plan.to_summarize.is_empty() {
                no_history(plan.previous.as_ref())
            } else {
                let req = match summary_request(
                    &plan.to_summarize,
                    (plan.previous.as_ref(), ""),
                    spec,
                    Some(Reasoning::Effort(Effort::Minimal)),
                ) {
                    Ok(r) => r,
                    Err(e) => return Some(Err(format!("compaction request invalid: {e}"))),
                };
                match self.run_summary_request(req, "compaction").await? {
                    Ok(t) => t.trim().to_string(),
                    Err(e) => return Some(Err(e)),
                }
            };
            if plan.turn_prefix.is_empty() {
                return Some(Ok(history_summary));
            }
            let prefix_req = match turn_prefix_request(
                &plan.turn_prefix,
                "",
                spec,
                Some(Reasoning::Effort(Effort::Minimal)),
            ) {
                Ok(r) => r,
                Err(e) => return Some(Err(format!("turn-prefix request invalid: {e}"))),
            };
            match self.run_summary_request(prefix_req, "turn prefix").await? {
                Ok(p) => Some(Ok(merge_split_turn(&history_summary, p.trim()))),
                Err(e) => Some(Err(e)),
            }
        }
        .await;
        if let Some(ref live) = deps.live_run {
            live.set_notice(None);
        }
        let summary = match outcome {
            None => return,
            Some(Ok(text)) => text,
            Some(Err(error)) => {
                tracing::error!(error = %error, "conversation compaction summary failed");
                state.back_off(6);
                return;
            }
        };
        let replaced = plan.replaces.len().min(state.conversation.messages().len());
        let next_state = SummaryState {
            summary,
            read_files: plan.files.read_files,
            modified_files: plan.files.modified_files,
        };
        let mut next_conv = state.conversation.clone();
        if apply_summary(&mut next_conv, &plan.replaces, &next_state).is_none() {
            state.back_off(6);
            return;
        }
        let compaction_id = format!("c-{}", uuid::Uuid::new_v4().simple());
        let ts = crate::util::now_ms();
        let prefix_count = summarized_prefix(&next_conv);
        let summary_id = if prefix_count > 0 {
            next_conv.entries().take(prefix_count).last().map(|e| e.id)
        } else {
            None
        };
        if let Some(summary_id) = summary_id {
            set_compaction_aside(
                &mut next_conv,
                summary_id,
                &CompactionMetaAside {
                    id: compaction_id.clone(),
                    original_message_count: replaced as u64,
                    ts,
                },
            );
        }
        match deps.store.save_conversation(&deps.session_id, &mut next_conv).await {
            Ok(seq) => {
                if let Some(ref live) = deps.live_run {
                    live.on_compacted(compaction_id, replaced as u64, ts);
                }
                state.conversation = next_conv;
                state.compactions += 1;
                state.anchor = None;
                state.cooldown = None;
                deps.last_committed_seq.fetch_max(seq, Ordering::AcqRel);
            }
            Err(error) => {
                tracing::error!(error = %error, "compaction save failed");
                state.back_off(6);
            }
        }
    }
}

impl AgentHook for SessionHook {
    async fn on_completion_call(&self, _ctx: &HookContext, event: CompletionCallEvent<'_>) -> CompletionCallAction {
        if self.deps.cancel.is_cancelled() {
            return CompletionCallAction::stop("cancelled");
        }
        let mut state = self.shared.lock().await;
        state.mirror_completion_call(event.history, event.prompt);
        if state.next_request_estimate() >= self.deps.compaction_trigger && state.may_compact() {
            self.compact(&mut state).await;
        }
        if state.compactions == 0 {
            return CompletionCallAction::continue_run();
        }
        match state.conversation.messages().split_last() {
            Some((_, history)) => CompletionCallAction::patch(RequestPatch::new().history(history.iter().cloned())),
            None => CompletionCallAction::continue_run(),
        }
    }

    async fn on_outcome(&self, _ctx: &HookContext, event: OutcomeEvent<'_>) -> OutcomeAction {
        if let Some(tc) = event.tool_context() {
            let result_ctx = tc.result_context();
            if let Ok(Some(FilesChanged(changes))) = result_ctx.get::<FilesChanged>() {
                for ch in &changes {
                    if let Some(ref live) = self.deps.live_run {
                        live.push_file_invalidated(ch.path.clone());
                    }
                    let cb = self.deps.callbacks.clone();
                    let p = ch.path.clone();
                    tokio::spawn(async move { cb.on_file_written(&p).await });
                }
            } else if let Ok(Some(_)) = result_ctx.get::<rig_core::tool::ExitStatus>() {
                let cb = self.deps.callbacks.clone();
                tokio::spawn(async move { cb.on_file_written(".").await });
            }
        }
        OutcomeAction::proceed()
    }

    async fn on_model_turn_finished(&self, _ctx: &HookContext, event: ModelTurnFinished<'_>) -> ModelTurnAction {
        let mut state = self.shared.lock().await;
        let through = state.conversation.entries().next_back().map(|e| e.id);
        if let Some(through) = through {
            state.anchor = Some(Anchor {
                usage: event.usage.clone(),
                through,
            });
        }
        ModelTurnAction::continue_run()
    }

    async fn on_run_settled(&self, _ctx: &HookContext, event: RunSettled<'_>) {
        if let Some(messages) = event.messages {
            self.shared.lock().await.adopt_run_messages(messages.iter().map(|m| (**m).clone()));
        }
    }
}
