use std::collections::HashSet;
use std::time::Duration;

use futures::StreamExt;
use rig::agent::MultiTurnStreamItem;
use rig::completion::{FinishReason, Message, Usage};
use rig::message::AssistantContent;
use rig::streaming::StreamEvent;

use crate::config;
use crate::llm::attachments::BuiltUserMessage;
use crate::llm::client::ChatAgent;
use crate::llm::compaction::{ChatRun, RunOutcome, RunResult};
use crate::llm::errors::{humanize_llm_error, is_context_overflow};
use crate::wire::events::TurnUsage;

fn turn_usage_from_rig(usage: &Usage) -> Option<TurnUsage> {
    Some(TurnUsage {
        context_tokens: usage.context_tokens()?,
        input_tokens: usage.input_tokens.unwrap_or(0),
        output_tokens: usage.output_tokens.unwrap_or(0),
        cached_tokens: usage.cached_input_tokens.unwrap_or(0),
        reasoning_tokens: usage.reasoning_tokens.unwrap_or(0),
    })
}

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
    let live = run.deps.live_run.clone();

    let history = run.input_history().await;
    let mut stream = agent
        .prompt(built.message)
        .history(history)
        .add_hook(run.hook())
        .max_turns(config::DEFAULT_MAX_TURNS)
        .ordered_by_footprint(true)
        .tool_concurrency(config::DEFAULT_TOOL_CONCURRENCY)
        .stream();

    let mut current_turn = 1usize;
    let mut awaiting_next_turn = false;
    let mut partial_text = String::new();
    let mut final_messages: Option<Vec<Message>> = None;
    let mut pending_usage: Option<TurnUsage> = None;
    let mut overflowed = false;
    let mut saw_final_response = false;
    let mut last_finish_reason: Option<FinishReason> = None;
    let mut pending_tools: HashSet<String> = HashSet::new();
    let chunk_timeout = Duration::from_secs(config::STREAM_CHUNK_TIMEOUT_SECS);
    let tool_timeout = Duration::from_secs(config::TOOL_EXECUTION_TIMEOUT_SECS);
    let mut last_activity = tokio::time::Instant::now();

    macro_rules! finish {
        ($outcome:expr) => {{
            let outcome = $outcome;
            let error = match &outcome {
                RunOutcome::Failed(msg) => Some(msg.clone()),
                _ => None,
            };
            if let Some(ref lr) = live {
                lr.on_run_ended_uncommitted(matches!(outcome, RunOutcome::Cancelled), error);
            }
            return RunResult {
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
                if awaiting_next_turn {
                    current_turn = current_turn.saturating_add(1);
                    awaiting_next_turn = false;
                }
                match &event {
                    StreamEvent::Text { text, .. } => partial_text.push_str(text),
                    StreamEvent::End { content: AssistantContent::Text(t), .. } if !t.text.trim().is_empty() => {
                        partial_text = t.text.clone();
                    }
                    _ => {}
                }
                if let Some(ref lr) = live {
                    lr.on_stream_event(current_turn, event);
                }
            }
            Ok(MultiTurnStreamItem::ToolCall { tool_call }) => {
                pending_tools.insert(tool_call.id.to_string());
                if let Some(ref lr) = live {
                    lr.on_tool_call(current_turn, &tool_call);
                }
            }
            Ok(MultiTurnStreamItem::ToolExecutionCommitted { tool_call }) => {
                if let Some(ref lr) = live {
                    lr.on_tool_committed(&tool_call);
                }
            }
            Ok(MultiTurnStreamItem::ToolResult { tool_result }) => {
                pending_tools.remove(&tool_result.call.to_string());
                if let Some(ref lr) = live {
                    lr.on_tool_result(&tool_result);
                }
            }
            Ok(MultiTurnStreamItem::CompletionCall(call)) => {
                partial_text.clear();
                awaiting_next_turn = true;
                last_finish_reason = call.finish_reason;
                if let Some(turn) = turn_usage_from_rig(&call.usage) {
                    let merged = merge_usage(pending_usage, turn);
                    pending_usage = Some(merged);
                    if let Some(ref lr) = live {
                        lr.on_usage(merged);
                    }
                }
            }
            Ok(MultiTurnStreamItem::ModelTurnRetried { turn }) => {
                partial_text.clear();
                if let Some(ref lr) = live {
                    lr.on_model_retried(turn);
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
    if matches!(last_finish_reason, Some(FinishReason::Length))
        && let Some(ref lr) = live
    {
        lr.set_notice(Some(
            "Response hit the output token limit and may be truncated.".to_string(),
        ));
    }
    finish!(RunOutcome::Completed)
}
