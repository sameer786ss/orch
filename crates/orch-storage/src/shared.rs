use chrono::{DateTime, SecondsFormat, Utc};
use orch_protocol::{
    ApprovalDecision, BudgetStatusDto, CompactionStatus, InteractionDto, InteractionStatus,
    OrchError, PushPlatform, RunInfoDto, RunStatus, ThinkingLevel, TimelineBlockDto,
    ToolPolicyDto, ToolPolicyScope, WorkedItemDto, WorkedToolCallStatus,
};
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde_json::json;

use crate::types::InteractionResolution;

pub const ACTIVE_RUN_STATUS_STRS: &[&str] = &["running", "waiting_interaction"];

#[must_use]
pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

#[must_use]
pub fn millis_to_iso(ms: i64) -> String {
    DateTime::<Utc>::from_timestamp_millis(ms)
        .unwrap_or_else(Utc::now)
        .to_rfc3339_opts(SecondsFormat::Millis, true)
}

#[must_use]
pub fn now_millis() -> i64 {
    Utc::now().timestamp_millis()
}

pub fn map_sqlx_err(err: sqlx::Error) -> OrchError {
    OrchError::internal(format!("Database error: {err}"))
}

#[must_use]
pub fn parse_thinking_level(raw: &str) -> ThinkingLevel {
    match raw {
        "low" => ThinkingLevel::Low,
        "high" => ThinkingLevel::High,
        _ => ThinkingLevel::Medium,
    }
}

#[must_use]
pub const fn thinking_level_str(level: ThinkingLevel) -> &'static str {
    match level {
        ThinkingLevel::Low => "low",
        ThinkingLevel::Medium => "medium",
        ThinkingLevel::High => "high",
    }
}

#[must_use]
pub fn parse_run_status(raw: &str) -> RunStatus {
    match raw {
        "running" => RunStatus::Running,
        "waiting_interaction" => RunStatus::WaitingInteraction,
        "completed" => RunStatus::Completed,
        "cancelled" => RunStatus::Cancelled,
        _ => RunStatus::Failed,
    }
}

#[must_use]
pub fn parse_policy_scope(raw: &str) -> ToolPolicyScope {
    if raw == "global" {
        ToolPolicyScope::Global
    } else {
        ToolPolicyScope::Workspace
    }
}

#[must_use]
pub const fn policy_scope_str(scope: ToolPolicyScope) -> &'static str {
    match scope {
        ToolPolicyScope::Global => "global",
        ToolPolicyScope::Workspace => "workspace",
    }
}

#[must_use]
pub fn parse_push_platform(raw: &str) -> PushPlatform {
    if raw == "android_fcm" {
        PushPlatform::AndroidFcm
    } else {
        PushPlatform::WebPush
    }
}

fn has_shell_unsafe_chars(cmd: &str) -> bool {
    cmd.contains("$(")
        || cmd.chars().any(|c| {
            matches!(
                c,
                ';' | '|' | '&' | '`' | '\n' | '\r' | '<' | '>' | '\\' | '$' | '(' | ')'
            )
        })
}

/// Check whether a saved `run_command` policy permits `command` in `workspace_uri`.
#[must_use]
pub fn matches_command_policy(
    policies: &[ToolPolicyDto],
    workspace_uri: &str,
    command: &str,
) -> bool {
    let normalized_cmd = command.trim();
    if normalized_cmd.is_empty() {
        return false;
    }

    for p in policies {
        if p.decision != "allow" {
            continue;
        }
        if p.scope == ToolPolicyScope::Workspace
            && p.workspace_uri.as_deref() != Some(workspace_uri)
        {
            continue;
        }
        let pat = p.pattern.trim();
        if pat.is_empty() {
            continue;
        }
        if pat == "*" || pat == normalized_cmd {
            return true;
        }
        if let Some(prefix_raw) = pat.strip_suffix('*') {
            if has_shell_unsafe_chars(normalized_cmd) {
                continue;
            }
            let prefix = prefix_raw.trim_end();
            if prefix.is_empty() {
                continue;
            }
            if normalized_cmd == prefix
                || normalized_cmd
                    .strip_prefix(prefix)
                    .is_some_and(|rest| rest.starts_with(' '))
            {
                return true;
            }
        }
    }
    false
}

#[must_use]
pub fn compute_budget_status(
    month_start: &str,
    spent_usd: Decimal,
    limit_usd: f64,
) -> BudgetStatusDto {
    let spent_rounded = spent_usd.round_dp(6);
    let spent_f64 = spent_rounded.to_f64().unwrap_or(0.0);
    let limit_dec = Decimal::from_f64_retain(limit_usd).unwrap_or(Decimal::ZERO);
    let remaining_dec = (limit_dec - spent_rounded).max(Decimal::ZERO).round_dp(6);
    let remaining_f64 = remaining_dec.to_f64().unwrap_or(0.0);
    BudgetStatusDto {
        month_start: month_start.to_string(),
        spent_usd: spent_f64,
        limit_usd,
        remaining_usd: remaining_f64,
        exceeded: spent_rounded >= limit_dec,
    }
}

#[must_use]
pub fn apply_interaction_resolution(
    base: InteractionDto,
    resolution: &InteractionResolution,
    resolved_at: String,
) -> InteractionDto {
    match base {
        InteractionDto::Approval {
            id,
            run_id,
            thread_id,
            tool_call_id,
            tool_name,
            command,
            cwd,
            created_at,
            ..
        } => InteractionDto::Approval {
            id,
            run_id,
            thread_id,
            tool_call_id,
            tool_name,
            command,
            cwd,
            status: InteractionStatus::Resolved,
            decision: Some(resolution.decision.unwrap_or(ApprovalDecision::Deny)),
            created_at,
            resolved_at: Some(resolved_at),
        },
        InteractionDto::Question {
            id,
            run_id,
            thread_id,
            tool_call_id,
            question,
            options,
            allow_free_text,
            created_at,
            ..
        } => InteractionDto::Question {
            id,
            run_id,
            thread_id,
            tool_call_id,
            question,
            options,
            allow_free_text,
            status: InteractionStatus::Resolved,
            answer: Some(resolution.answer.clone().unwrap_or_default()),
            created_at,
            resolved_at: Some(resolved_at),
        },
    }
}

#[must_use]
pub fn expire_interaction(base: InteractionDto, resolved_at: String) -> InteractionDto {
    match base {
        InteractionDto::Approval {
            id,
            run_id,
            thread_id,
            tool_call_id,
            tool_name,
            command,
            cwd,
            decision,
            created_at,
            ..
        } => InteractionDto::Approval {
            id,
            run_id,
            thread_id,
            tool_call_id,
            tool_name,
            command,
            cwd,
            status: InteractionStatus::Expired,
            decision,
            created_at,
            resolved_at: Some(resolved_at),
        },
        InteractionDto::Question {
            id,
            run_id,
            thread_id,
            tool_call_id,
            question,
            options,
            allow_free_text,
            answer,
            created_at,
            ..
        } => InteractionDto::Question {
            id,
            run_id,
            thread_id,
            tool_call_id,
            question,
            options,
            allow_free_text,
            status: InteractionStatus::Expired,
            answer,
            created_at,
            resolved_at: Some(resolved_at),
        },
    }
}

#[must_use]
pub fn close_stale_block(
    block: TimelineBlockDto,
    now_ms: i64,
    error_message: &str,
) -> TimelineBlockDto {
    let duration = (now_ms - block.started_at()).max(0);
    match block {
        TimelineBlockDto::Compaction {
            id,
            thread_id,
            run_id,
            seq,
            tokens_before,
            tokens_after,
            context_window,
            threshold_pct,
            summary,
            started_at,
            ..
        } => TimelineBlockDto::Compaction {
            id,
            thread_id,
            run_id,
            seq,
            status: CompactionStatus::Failed,
            tokens_before,
            tokens_after,
            context_window,
            threshold_pct,
            summary,
            started_at,
            finished_at: Some(now_ms),
            duration_ms: Some(duration),
        },
        TimelineBlockDto::Worked {
            id,
            thread_id,
            run_id,
            seq,
            items,
            started_at,
            ..
        } => {
            let closed_items = items
                .into_iter()
                .map(|item| match item {
                    WorkedItemDto::Thought(mut t) => {
                        if t.finished_at.is_none() {
                            t.finished_at = Some(now_ms);
                            t.duration_ms = Some((now_ms - t.started_at).max(0));
                        }
                        WorkedItemDto::Thought(t)
                    }
                    WorkedItemDto::ToolCall(mut tc) => {
                        if matches!(
                            tc.status,
                            WorkedToolCallStatus::Running | WorkedToolCallStatus::WaitingApproval
                        ) {
                            tc.status = WorkedToolCallStatus::Error;
                            tc.is_error = Some(true);
                            tc.result = Some(json!({ "error": error_message }));
                        }
                        WorkedItemDto::ToolCall(tc)
                    }
                })
                .collect();
            TimelineBlockDto::Worked {
                id,
                thread_id,
                run_id,
                seq,
                items: closed_items,
                started_at,
                finished_at: Some(now_ms),
                duration_ms: Some(duration),
            }
        }
        TimelineBlockDto::Response {
            id,
            thread_id,
            run_id,
            seq,
            text,
            started_at,
            ..
        } => TimelineBlockDto::Response {
            id,
            thread_id,
            run_id,
            seq,
            text,
            started_at,
            finished_at: Some(now_ms),
            duration_ms: Some(duration),
        },
        other @ TimelineBlockDto::User { .. } => other,
    }
}

#[must_use]
pub fn run_row_to_dto(
    id: String,
    thread_id: String,
    status: &str,
    started_at: String,
    finished_at: Option<String>,
    error_message: Option<String>,
) -> RunInfoDto {
    RunInfoDto {
        id,
        thread_id,
        status: parse_run_status(status),
        started_at,
        finished_at,
        error_message,
    }
}
