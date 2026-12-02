use std::collections::HashSet;
use std::time::Duration;

use futures::StreamExt;
use rig::agent::MultiTurnStreamItem;
use rig::completion::Message;
use serde_json::Value;

use crate::config;
use crate::events::{TurnUsage, TurnUsageExt};
use crate::llm::attachments::BuiltUserMessage;
use crate::llm::client::ChatAgent;
use crate::llm::compaction::{ChatRun, RunOutcome, RunResult};
use crate::llm::errors::{humanize_llm_error, is_context_overflow};
use crate::persistence::StepCommit;
use crate::session;
use crate::tools::tool_display_info;
use crate::turn::recorder::{emit_all, TurnRecorder};
use crate::util::clip_middle;

fn merge_usage(acc: Option<TurnUsage>, next: TurnUsage) -> TurnUsage {
    match acc {
        Some(prev) => TurnUsage {
            context_tokens: next.context_tokens,
            input_tokens: prev.input_tokens.saturating_add(next.input_tokens),
            output_tokens: prev.output_tokens.saturating_add(next.output_tokens),
            cached_tokens: prev.cached_tokens.saturating_add(next.cached_tokens),
            reasoning_tokens: prev.reasoning_tokens.saturating_add(next.reasoning_tokens),
        },
        None => next,
    }
}

pub async fn run_chat(agent: ChatAgent, run: &ChatRun, built: BuiltUserMessage) -> RunResult {
    let cancel = run.deps.cancel.clone();
    let recorder = run.deps.recorder.clone();
    let sink = run.deps.event_sink.clone();
    let store = &run.deps.store;
    let session_id = &run.deps.session_id;

    if let Err(error) = run.persist_user_event(&built.history_event).await {
        tracing::error!(error = %error, "failed to persist user history");
    }

    let history = run.history().await;
    let mut stream = agent
        .prompt(built.message)
        .history(history)
        .add_hook(run.hook())
        .max_turns(config::DEFAULT_MAX_TURNS)
        .tool_concurrency(config::DEFAULT_TOOL_CONCURRENCY)
        .stream();

    let mut final_messages: Option<Vec<Message>> = None;
    let mut pending_usage: Option<TurnUsage> = None;
    let mut overflowed = false;
    let mut saw_final_response = false;
    let mut pending_tools: HashSet<String> = HashSet::new();
    let chunk_timeout = Duration::from_secs(config::STREAM_CHUNK_TIMEOUT_SECS);
    let tool_timeout = Duration::from_secs(config::TOOL_EXECUTION_TIMEOUT_SECS);
    let mut last_activity = tokio::time::Instant::now();
    let mut commit_index = 0u64;

    macro_rules! finish {
        ($outcome:expr) => {{
            let outcome = $outcome;
            let stopped = !matches!(outcome, RunOutcome::Completed);
            let failure_message = match &outcome {
                RunOutcome::Failed(reason) => Some(reason.as_str()),
                _ => None,
            };
            let (live, records, partial_text) = recorder.lock().finish(stopped, failure_message);
            emit_all(sink.as_ref(), live);
            return RunResult {
                records,
                outcome,
                partial_text,
                final_messages: final_messages.take(),
                pending_usage: pending_usage.take(),
                overflowed,
            };
        }};
    }

    loop {
        let wait = if pending_tools.is_empty() { chunk_timeout } else { tool_timeout };
        let item = tokio::select! {
            biased;
            _ = cancel.cancelled() => finish!(RunOutcome::Cancelled),
            _ = tokio::time::sleep_until(last_activity + wait) => {
                let message = if pending_tools.is_empty() {
                    format!("stream timed out: no data received from the model for {}s", config::STREAM_CHUNK_TIMEOUT_SECS)
                } else {
                    format!("tool execution timed out after {}s", config::TOOL_EXECUTION_TIMEOUT_SECS)
                };
                finish!(RunOutcome::Failed(message));
            }
            next = stream.next() => match next {
                Some(item) => {
                    last_activity = tokio::time::Instant::now();
                    item
                }
                None => break,
            },
        };

        match item {
            Ok(MultiTurnStreamItem::StreamAssistantItem(rig::streaming::Item::Event(event))) => {
                let live = match event {
                    rig::streaming::StreamEvent::Text { text, .. } => recorder.lock().on_text_delta(text),
                    rig::streaming::StreamEvent::Reasoning { text, .. } => recorder.lock().on_reasoning_delta(text),
                    _ => Vec::new(),
                };
                emit_all(sink.as_ref(), live);
            }
            Ok(MultiTurnStreamItem::ToolCall { tool_call }) => {
                let was_idle = pending_tools.is_empty();
                let arguments = Value::Object(tool_call.function.arguments.clone());
                let wire_id = tool_call.id.to_string();
                let call_name = tool_call.function.name.to_string();
                pending_tools.insert(wire_id.clone());
                let display = tool_display_info(&call_name, &arguments);
                let live = recorder.lock().on_tool_call(wire_id, call_name, arguments, display);
                emit_all(sink.as_ref(), live);
                if was_idle {
                    let batch = recorder.lock().peek_completed();
                    let usage = pending_usage.take();
                    if !batch.is_empty() || usage.is_some() {
                        commit_index += 1;
                        let batch_len = batch.len();
                        let events_for_live = run.deps.live_run.as_ref().map(|_| batch.clone());
                        let commit = StepCommit {
                            idempotency_key: Some(format!("{}:step:{commit_index}", run.deps.run_id)),
                            events: batch,
                            usage,
                            context_tokens: usage.map(|u| u.context_tokens),
                            appended_messages: Vec::new(),
                            snapshot: None,
                            release_run_id: None,
                        };
                        match store.commit_step(session_id, commit).await {
                            Ok(ack) => {
                                recorder.lock().ack_completed(batch_len);
                                run.record_step_ack(ack, events_for_live.unwrap_or_default()).await;
                            }
                            Err(error) => {
                                if let Some(u) = usage {
                                    pending_usage = Some(merge_usage(pending_usage, u));
                                }
                                tracing::error!(error = %error, "atomic step commit failed; retaining batch for retry");
                            }
                        }
                    }
                }
            }
            Ok(MultiTurnStreamItem::ToolResult { tool_result }) => {
                let wire_id = tool_result.call.to_string();
                pending_tools.remove(&wire_id);
                let output = clip_middle(
                    &session::render_tool_result(&tool_result.content),
                    config::MAX_VIEW_TOOL_OUTPUT_CHARS,
                );
                let live = recorder.lock().on_tool_result(wire_id, tool_result.is_error, output);
                emit_all(sink.as_ref(), live);
            }
            Ok(MultiTurnStreamItem::CompletionCall(call)) => {
                recorder.lock().reset_partial_text();
                if let Some(turn) = TurnUsage::from_rig(&call.usage) {
                    sink.send(TurnRecorder::usage_event(turn));
                    pending_usage = Some(merge_usage(pending_usage, turn));
                }
            }
            Ok(MultiTurnStreamItem::FinalResponse(response)) => {
                final_messages = Some(response.messages);
                saw_final_response = true;
            }
            Ok(_) => {}
            Err(error) => {
                if cancel.is_cancelled() {
                    finish!(RunOutcome::Cancelled);
                }
                overflowed = is_context_overflow(&error);
                finish!(RunOutcome::Failed(humanize_llm_error(&error)));
            }
        }
    }

    if !saw_final_response {
        finish!(RunOutcome::Failed("model stream ended before a final response".to_string()));
    }
    finish!(RunOutcome::Completed)
}
