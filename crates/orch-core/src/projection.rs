use std::collections::hash_map::Entry as MapEntry;
use std::collections::{BTreeMap, HashMap, HashSet};

use crate::wire::events::{SessionRecordPage, ToolStatus};
use crate::wire::views::{
    AttachmentView, ChatMessageView, MessageItemView, MessageRole, ToolDiffSummary,
};
use rig::completion::Message;
use rig::conversation::{
    is_attachment_text, Aside, AsideId, Author, CallRef, Conversation, EntryRef, Halt, MessageId,
    TurnEnd, TurnRecord,
};
use rig::message::{AssistantContent, CallId, StopReason, ToolResult, ToolResultContent, UserContent};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::config;
use crate::tools::tool_display_info;
use crate::util::clip_middle;

fn render_tool_result<'a>(content: impl IntoIterator<Item = &'a ToolResultContent>) -> String {
    content
        .into_iter()
        .filter_map(|part| match part {
            ToolResultContent::Text(t) => Some(t.text.as_str()),
            _ => None,
        })
        .collect()
}

pub fn project_tool_output<'a>(
    name: &str,
    content: impl IntoIterator<Item = &'a ToolResultContent>,
) -> Option<String> {
    if name != "shell" {
        return None;
    }
    Some(clip_middle(
        &render_tool_result(content),
        config::MAX_VIEW_TOOL_OUTPUT_CHARS,
    ))
}

pub const ORCH_ATTACHMENTS_ASIDE: &str = "orch.attachments";
pub const ORCH_COMPACTION_ASIDE: &str = "orch.compaction";
pub const ORCH_TIMING_ASIDE: &str = "orch.timing";
pub const ORCH_DIFFS_ASIDE: &str = "orch.diffs";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompactionMetaAside {
    pub id: String,
    pub original_message_count: u64,
    pub ts: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnTimingAside {
    #[serde(default)]
    pub work_durations_ms: Vec<Option<u64>>,
    #[serde(default)]
    pub reasoning_durations_ms: Vec<Option<u64>>,
}

impl TurnTimingAside {
    pub fn is_empty(&self) -> bool {
        self.work_durations_ms.iter().all(Option::is_none)
            && self.reasoning_durations_ms.iter().all(Option::is_none)
    }
}

/// Stride between consecutive conversation entries (`1024, 2048, 3072, ...`),
/// reserving `1..1024` for pre-message standalone turn outcomes on an empty
/// session and `entry_seq(id) + 1..` for turn outcomes and standalone failures
/// anchored after each entry so `last_seq` strictly advances on every turn.
pub const SEQ_STRIDE: i64 = 1024;

pub fn entry_seq(id: MessageId) -> i64 {
    (id.get() as i64 + 1) * SEQ_STRIDE
}

pub fn last_seq_of(conv: &Conversation) -> i64 {
    let entry_max = conv.entries().next_back().map(|e| entry_seq(e.id)).unwrap_or(0);
    project_conversation(conv)
        .into_iter()
        .map(|(_, last, _)| last)
        .fold(entry_max, i64::max)
}

pub fn set_attachments_aside(conv: &mut Conversation, after: MessageId, attachments: &[AttachmentView]) {
    if attachments.is_empty() {
        return;
    }
    let val = serde_json::to_value(attachments).unwrap_or_default();
    conv.add_aside(Aside::new(ORCH_ATTACHMENTS_ASIDE, Author::rig(), val).after(Some(after)));
}

pub fn set_compaction_aside(conv: &mut Conversation, after: MessageId, meta: &CompactionMetaAside) {
    let val = serde_json::to_value(meta).unwrap_or_default();
    conv.add_aside(Aside::new(ORCH_COMPACTION_ASIDE, Author::rig(), val).after(Some(after)));
}

pub fn set_timing_aside(conv: &mut Conversation, after: MessageId, timing: &TurnTimingAside) {
    if timing.is_empty() {
        return;
    }
    let val = serde_json::to_value(timing).unwrap_or_default();
    conv.add_aside(Aside::new(ORCH_TIMING_ASIDE, Author::rig(), val).after(Some(after)));
}

pub fn set_diffs_aside(
    conv: &mut Conversation,
    after: MessageId,
    diffs: &BTreeMap<String, ToolDiffSummary>,
) {
    if diffs.is_empty() {
        return;
    }
    let val = serde_json::to_value(diffs).unwrap_or_default();
    conv.add_aside(Aside::new(ORCH_DIFFS_ASIDE, Author::rig(), val).after(Some(after)));
}

fn collect_tool_results<'a>(
    conv: &'a Conversation,
    summary_author: &Author,
) -> HashMap<CallRef, &'a ToolResult> {
    let mut pending: Vec<(CallRef, &CallId)> = Vec::new();
    let mut map = HashMap::new();
    for entry in conv.entries() {
        if entry.author == Some(summary_author) {
            continue;
        }
        if entry.is_stop_marker() {
            pending.clear();
            continue;
        }
        match entry.message {
            Message::System { .. } => {}
            Message::User { content } => {
                for part in content {
                    if let UserContent::ToolResult(tr) = part
                        && let Some(pos) = pending.iter().position(|(_, id)| *id == &tr.call)
                    {
                        let (call_ref, _) = pending.remove(pos);
                        map.insert(call_ref, tr);
                    }
                }
                if entry.is_request() {
                    pending.clear();
                }
            }
            Message::Assistant(reply) => {
                pending.clear();
                if !reply.stop.as_ref().is_some_and(StopReason::is_failure) {
                    for (call_ref, tc) in CallRef::calls(entry.id, reply) {
                        pending.push((call_ref, &tc.id));
                    }
                }
            }
        }
    }
    map
}

fn chronological_seqs(conv: &Conversation, summary_author: &Author) -> HashMap<MessageId, i64> {
    let entries: Vec<EntryRef<'_>> = conv.entries().collect();
    let mut out = HashMap::with_capacity(entries.len());
    let mut next_seq: Option<i64> = None;
    for entry in entries.into_iter().rev() {
        let seq = if entry.author == Some(summary_author) {
            next_seq
                .map(|n| n.saturating_sub(1).max(1))
                .unwrap_or_else(|| entry_seq(entry.id))
        } else {
            entry_seq(entry.id)
        };
        next_seq = Some(seq);
        out.insert(entry.id, seq);
    }
    out
}

struct IndexedAsides {
    attachments: HashMap<MessageId, Vec<AttachmentView>>,
    compactions: HashMap<MessageId, CompactionMetaAside>,
    timings: HashMap<MessageId, TurnTimingAside>,
    diffs_by_turn: HashMap<MessageId, HashMap<String, ToolDiffSummary>>,
    diffs_global: HashMap<String, ToolDiffSummary>,
}

fn index_asides(conv: &Conversation) -> IndexedAsides {
    let mut out = IndexedAsides {
        attachments: HashMap::new(),
        compactions: HashMap::new(),
        timings: HashMap::new(),
        diffs_by_turn: HashMap::new(),
        diffs_global: HashMap::new(),
    };
    for (_, aside) in conv.asides() {
        let Some(after) = aside.after else { continue };
        if let Some(a) = aside.read::<Vec<AttachmentView>>(ORCH_ATTACHMENTS_ASIDE) {
            out.attachments.insert(after, a);
        } else if let Some(c) = aside.read::<CompactionMetaAside>(ORCH_COMPACTION_ASIDE) {
            out.compactions.insert(after, c);
        } else if let Some(t) = aside.read::<TurnTimingAside>(ORCH_TIMING_ASIDE) {
            out.timings.insert(after, t);
        } else if let Some(d) = aside.read::<HashMap<String, ToolDiffSummary>>(ORCH_DIFFS_ASIDE) {
            for (k, v) in &d {
                out.diffs_global.insert(k.clone(), v.clone());
            }
            out.diffs_by_turn.entry(after).or_default().extend(d);
        }
    }
    out
}

fn extract_user_text(msg: &Message) -> String {
    let Message::User { content } = msg else { return String::new() };
    content
        .iter()
        .filter_map(|p| match p {
            UserContent::Text(t) if !is_attachment_text(&t.text) => Some(t.text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn finish_assistant(current: &mut Option<(i64, i64, ChatMessageView)>, out: &mut Vec<(i64, i64, ChatMessageView)>) {
    let Some((first, last, mut msg)) = current.take() else { return };
    if !msg.items.is_empty() || msg.error.is_some() || msg.notice.is_some() {
        for item in &mut msg.items {
            match item {
                MessageItemView::Text { active, .. }
                | MessageItemView::Reasoning { active, .. }
                | MessageItemView::Work { active, .. } => *active = false,
                MessageItemView::ToolCall { status, .. } if *status == ToolStatus::Running => {
                    *status = ToolStatus::Done;
                }
                _ => {}
            }
        }
        out.push((first, last, msg));
    }
}

fn entry_ts_ms(made: u64) -> Option<i64> {
    if made == 0 {
        None
    } else if made < 10_000_000_000 {
        Some((made as i64).saturating_mul(1000))
    } else {
        Some(made as i64)
    }
}

fn ensure_assistant<'a>(
    current: &'a mut Option<(i64, i64, ChatMessageView)>,
    entry: &EntryRef<'_>,
    seq: i64,
) -> &'a mut (i64, i64, ChatMessageView) {
    current.get_or_insert_with(|| {
        (
            seq,
            seq,
            ChatMessageView {
                id: format!("m{}", entry.id.get()),
                role: MessageRole::Assistant,
                text: None,
                items: Vec::new(),
                attachments: Vec::new(),
                streaming: false,
                error: None,
                notice: None,
                ts: entry_ts_ms(entry.made),
            },
        )
    })
}

struct TurnOutcomes {
    by_request: HashMap<MessageId, TurnEnd>,
    standalone_after: HashMap<Option<MessageId>, Vec<(AsideId, TurnEnd)>>,
}

fn index_turn_outcomes(conv: &Conversation) -> TurnOutcomes {
    let request_ids: HashSet<MessageId> = conv
        .entries()
        .filter(|e| e.is_request())
        .map(|e| e.id)
        .collect();
    let entry_ids: HashSet<MessageId> = conv.entries().map(|e| e.id).collect();
    let mut by_request = HashMap::new();
    let mut standalone_after: HashMap<Option<MessageId>, Vec<(AsideId, TurnEnd)>> = HashMap::new();

    for (aside_id, aside) in conv.asides() {
        let Some(TurnRecord { start, end: Some(end), .. }) = TurnRecord::of(aside) else {
            continue;
        };
        if let Some(after_id) = aside.after
            && request_ids.contains(&after_id)
        {
            match by_request.entry(after_id) {
                MapEntry::Vacant(slot) => {
                    slot.insert(end);
                }
                MapEntry::Occupied(_) => {
                    standalone_after
                        .entry(Some(after_id))
                        .or_default()
                        .push((aside_id, end));
                }
            }
            continue;
        }
        if let Some(req) = conv.request(start)
            && !by_request.contains_key(&req.id)
        {
            by_request.insert(req.id, end);
            continue;
        }
        let anchor = aside.after.filter(|id| entry_ids.contains(id));
        standalone_after
            .entry(anchor)
            .or_default()
            .push((aside_id, end));
    }

    TurnOutcomes {
        by_request,
        standalone_after,
    }
}

fn ensure_work_item(
    msg: &mut ChatMessageView,
    work_active: &mut bool,
    timing: Option<&TurnTimingAside>,
    work_timing_idx: &mut usize,
) {
    if !*work_active {
        let work_id = format!("{}-work-{}", msg.id, msg.items.len());
        let duration_ms = timing
            .and_then(|t| t.work_durations_ms.get(*work_timing_idx).copied().flatten());
        *work_timing_idx += 1;
        msg.items.push(MessageItemView::Work {
            id: work_id,
            active: false,
            stopped: false,
            duration_ms,
        });
        *work_active = true;
    }
}

fn mark_work_stopped(
    msg: &mut ChatMessageView,
    timing: Option<&TurnTimingAside>,
    work_timing_idx: &mut usize,
) {
    if let Some(MessageItemView::Work { stopped, .. }) = msg
        .items
        .iter_mut()
        .rev()
        .find(|i| matches!(i, MessageItemView::Work { .. }))
    {
        *stopped = true;
    } else {
        let duration_ms = timing
            .and_then(|t| t.work_durations_ms.get(*work_timing_idx).copied().flatten());
        *work_timing_idx += 1;
        msg.items.insert(
            0,
            MessageItemView::Work {
                id: format!("{}-stopped", msg.id),
                active: false,
                stopped: true,
                duration_ms,
            },
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn apply_turn_end(
    end: Option<TurnEnd>,
    turn_id: MessageId,
    turn_seq: i64,
    turn_ts: Option<i64>,
    timing: Option<&TurnTimingAside>,
    work_timing_idx: &mut usize,
    current: &mut Option<(i64, i64, ChatMessageView)>,
    out: &mut Vec<(i64, i64, ChatMessageView)>,
) {
    match end {
        Some(TurnEnd::Failed { why }) => {
            if let Some((_, last, msg)) = current.as_mut() {
                msg.error = Some(why);
                *last = (*last).max(turn_seq) + 1;
            } else {
                let end_seq = turn_seq + 1;
                out.push((
                    end_seq,
                    end_seq,
                    ChatMessageView {
                        id: format!("m{}-err", turn_id.get()),
                        role: MessageRole::Assistant,
                        text: None,
                        items: Vec::new(),
                        attachments: Vec::new(),
                        streaming: false,
                        error: Some(why),
                        notice: None,
                        ts: turn_ts,
                    },
                ));
            }
        }
        Some(TurnEnd::Stopped { .. }) => {
            if let Some((_, last, msg)) = current.as_mut() {
                mark_work_stopped(msg, timing, work_timing_idx);
                *last = (*last).max(turn_seq) + 1;
            } else {
                let duration_ms = timing
                    .and_then(|t| t.work_durations_ms.get(*work_timing_idx).copied().flatten());
                *work_timing_idx += 1;
                let end_seq = turn_seq + 1;
                out.push((
                    end_seq,
                    end_seq,
                    ChatMessageView {
                        id: format!("m{}-stop", turn_id.get()),
                        role: MessageRole::Assistant,
                        text: None,
                        items: vec![MessageItemView::Work {
                            id: format!("m{}-stopped", turn_id.get()),
                            active: false,
                            stopped: true,
                            duration_ms,
                        }],
                        attachments: Vec::new(),
                        streaming: false,
                        error: None,
                        notice: None,
                        ts: turn_ts,
                    },
                ));
            }
        }
        _ => {}
    }
}

fn emit_standalone_turn_end(
    aside_id: AsideId,
    end: TurnEnd,
    seq: i64,
    out: &mut Vec<(i64, i64, ChatMessageView)>,
) {
    match end {
        TurnEnd::Failed { why } => {
            out.push((
                seq,
                seq,
                ChatMessageView {
                    id: format!("m-err-{}", aside_id.get()),
                    role: MessageRole::Assistant,
                    text: None,
                    items: Vec::new(),
                    attachments: Vec::new(),
                    streaming: false,
                    error: Some(why),
                    notice: None,
                    ts: None,
                },
            ));
        }
        TurnEnd::Stopped { .. } => {
            out.push((
                seq,
                seq,
                ChatMessageView {
                    id: format!("m-stop-{}", aside_id.get()),
                    role: MessageRole::Assistant,
                    text: None,
                    items: vec![MessageItemView::Work {
                        id: format!("m-stopped-{}", aside_id.get()),
                        active: false,
                        stopped: true,
                        duration_ms: None,
                    }],
                    attachments: Vec::new(),
                    streaming: false,
                    error: None,
                    notice: None,
                    ts: None,
                },
            ));
        }
        TurnEnd::Answered { .. } => {}
    }
}

fn flush_standalone_anchors(
    pending: &mut Vec<(MessageId, i64)>,
    standalone_after: &mut HashMap<Option<MessageId>, Vec<(AsideId, TurnEnd)>>,
    out: &mut Vec<(i64, i64, ChatMessageView)>,
) {
    for (anchor_id, anchor_seq) in pending.drain(..) {
        if let Some(list) = standalone_after.remove(&Some(anchor_id)) {
            let mut base = out
                .last()
                .map(|(_, last, _)| *last)
                .unwrap_or(0)
                .max(anchor_seq);
            for (aside_id, end) in list {
                base += 1;
                emit_standalone_turn_end(aside_id, end, base, out);
            }
        }
    }
}

pub fn project_conversation(conv: &Conversation) -> Vec<(i64, i64, ChatMessageView)> {
    let summary_author = rig_memory::summary_author();
    let seqs = chronological_seqs(conv, &summary_author);
    let tool_results = collect_tool_results(conv, &summary_author);
    let asides = index_asides(conv);
    let mut turn_outcomes = index_turn_outcomes(conv);

    let mut out = Vec::new();
    let mut current: Option<(i64, i64, ChatMessageView)> = None;
    let mut active_turn: Option<(MessageId, i64, Option<i64>)> = None;
    let mut pending_anchors: Vec<(MessageId, i64)> = Vec::new();
    let mut work_open = false;
    let mut work_timing_idx = 0usize;
    let mut reasoning_timing_idx = 0usize;

    if let Some(early) = turn_outcomes.standalone_after.remove(&None) {
        let mut seq = 0i64;
        for (aside_id, end) in early {
            seq += 1;
            emit_standalone_turn_end(aside_id, end, seq, &mut out);
        }
    }

    for entry in conv.entries() {
        let seq = seqs.get(&entry.id).copied().unwrap_or_else(|| entry_seq(entry.id));
        if entry.author == Some(&summary_author) {
            let slot = ensure_assistant(&mut current, &entry, seq);
            slot.1 = seq;
            work_open = false;
            let meta = asides.compactions.get(&entry.id);
            slot.2.items.push(MessageItemView::Compacted {
                id: meta.map(|m| m.id.clone()).unwrap_or_else(|| format!("cmp-{}", entry.id.get())),
                original_message_count: meta.map_or(0, |m| m.original_message_count),
                ts: meta.map_or_else(|| entry_ts_ms(entry.made).unwrap_or(0), |m| m.ts),
            });
            pending_anchors.push((entry.id, seq));
            continue;
        }
        if entry.is_stop_marker() {
            pending_anchors.push((entry.id, seq));
            continue;
        }
        match entry.message {
            Message::System { .. } => {
                pending_anchors.push((entry.id, seq));
            }
            Message::User { .. } if !entry.is_request() => {
                if let Some(slot) = current.as_mut() {
                    slot.1 = seq;
                }
                pending_anchors.push((entry.id, seq));
            }
            Message::User { .. } => {
                if let Some((prev_id, prev_seq, prev_ts)) = active_turn.take() {
                    apply_turn_end(
                        turn_outcomes.by_request.get(&prev_id).cloned(),
                        prev_id,
                        prev_seq,
                        prev_ts,
                        asides.timings.get(&prev_id),
                        &mut work_timing_idx,
                        &mut current,
                        &mut out,
                    );
                }
                finish_assistant(&mut current, &mut out);
                flush_standalone_anchors(
                    &mut pending_anchors,
                    &mut turn_outcomes.standalone_after,
                    &mut out,
                );
                work_open = false;
                work_timing_idx = 0;
                reasoning_timing_idx = 0;
                let text = extract_user_text(entry.message);
                let attachments = asides.attachments.get(&entry.id).cloned().unwrap_or_default();
                let user_ts = entry_ts_ms(entry.made);
                out.push((
                    seq,
                    seq,
                    ChatMessageView {
                        id: format!("m{}", entry.id.get()),
                        role: MessageRole::User,
                        text: Some(text),
                        items: Vec::new(),
                        attachments,
                        streaming: false,
                        error: None,
                        notice: None,
                        ts: user_ts,
                    },
                ));
                active_turn = Some((entry.id, seq, user_ts));
                pending_anchors.push((entry.id, seq));
            }
            Message::Assistant(reply) => {
                let slot = ensure_assistant(&mut current, &entry, seq);
                slot.1 = seq;
                if let Some(ts) = entry_ts_ms(entry.made) {
                    slot.2.ts = Some(ts);
                }
                let turn_timing = active_turn.and_then(|(id, _, _)| asides.timings.get(&id));
                let turn_diffs = active_turn.and_then(|(id, _, _)| asides.diffs_by_turn.get(&id));
                let msg = &mut slot.2;
                let mut idx = msg.items.len();
                let mut call_index = 0u32;
                for block in &reply.content {
                    match block {
                        AssistantContent::Reasoning(r) if !r.text.trim().is_empty() => {
                            ensure_work_item(msg, &mut work_open, turn_timing, &mut work_timing_idx);
                            let duration_ms = turn_timing.and_then(|t| {
                                t.reasoning_durations_ms
                                    .get(reasoning_timing_idx)
                                    .copied()
                                    .flatten()
                            });
                            reasoning_timing_idx += 1;
                            msg.items.push(MessageItemView::Reasoning {
                                id: format!("{}-{idx}", msg.id),
                                text: r.text.clone(),
                                active: false,
                                duration_ms,
                            });
                            idx += 1;
                        }
                        AssistantContent::ToolCall(tc) => {
                            let call_ref = CallRef {
                                reply: entry.id,
                                index: call_index,
                            };
                            call_index += 1;
                            let call_id = tc.id.to_string();
                            let name = tc.function.name.to_string();
                            let args = Value::Object(tc.function.arguments.clone());
                            let mut display = tool_display_info(&name, &args);
                            let (output, status) = match tool_results.get(&call_ref) {
                                Some(tr) => (
                                    project_tool_output(&name, &tr.content),
                                    if tr.is_error { ToolStatus::Error } else { ToolStatus::Done },
                                ),
                                None => (None, ToolStatus::Error),
                            };
                            let diff = turn_diffs
                                .and_then(|m| m.get(&call_id).cloned())
                                .or_else(|| asides.diffs_global.get(&call_id).cloned());
                            if let Some(ref d) = diff {
                                display.added_lines = (d.added_lines > 0).then_some(d.added_lines);
                                display.removed_lines =
                                    (d.removed_lines > 0).then_some(d.removed_lines);
                            }
                            ensure_work_item(msg, &mut work_open, turn_timing, &mut work_timing_idx);
                            msg.items.push(MessageItemView::ToolCall {
                                id: call_id,
                                name,
                                display,
                                output,
                                status,
                                diff,
                            });
                            idx += 1;
                        }
                        AssistantContent::Text(t) if !t.text.trim().is_empty() => {
                            work_open = false;
                            msg.items.push(MessageItemView::Text {
                                id: format!("{}-{idx}", msg.id),
                                text: t.text.clone(),
                                active: false,
                            });
                            idx += 1;
                        }
                        _ => {}
                    }
                }
                pending_anchors.push((entry.id, seq));
            }
        }
    }

    let last_turn_timing = active_turn.and_then(|(id, _, _)| asides.timings.get(&id));
    if let Some((turn_id, turn_seq, turn_ts)) = active_turn.take() {
        apply_turn_end(
            turn_outcomes.by_request.get(&turn_id).cloned(),
            turn_id,
            turn_seq,
            turn_ts,
            last_turn_timing,
            &mut work_timing_idx,
            &mut current,
            &mut out,
        );
    }

    if conv.halted() == Some(Halt::Stopped)
        && let Some((_, _, msg)) = current.as_mut()
    {
        mark_work_stopped(msg, last_turn_timing, &mut work_timing_idx);
    }

    finish_assistant(&mut current, &mut out);
    flush_standalone_anchors(
        &mut pending_anchors,
        &mut turn_outcomes.standalone_after,
        &mut out,
    );
    out
}

pub fn project_page(conv: &Conversation, limit: usize, before: Option<i64>) -> SessionRecordPage {
    let projected = project_conversation(conv);
    let last_seq = projected
        .iter()
        .map(|(_, last, _)| *last)
        .fold(last_seq_of(conv), i64::max);
    let eligible: Vec<(i64, i64, ChatMessageView)> = match before {
        Some(b) => projected.into_iter().filter(|(_, last, _)| *last < b).collect(),
        None => projected,
    };
    let take = limit.max(1);
    let total = eligible.len();
    let start = total.saturating_sub(take);
    let has_more = start > 0;
    let slice = eligible.into_iter().skip(start).collect::<Vec<_>>();
    let earliest_seq = slice.first().map(|(first, _, _)| *first);
    let messages = slice.into_iter().map(|(_, _, m)| m).collect();
    SessionRecordPage {
        messages,
        has_more,
        earliest_seq,
        last_seq,
    }
}

pub fn project_after(conv: &Conversation, after_seq: i64) -> (i64, Vec<ChatMessageView>) {
    let projected = project_conversation(conv);
    let last_seq = projected
        .iter()
        .map(|(_, last, _)| *last)
        .fold(last_seq_of(conv), i64::max);
    let messages = projected
        .into_iter()
        .filter(|(_, last, _)| *last > after_seq)
        .map(|(_, _, m)| m)
        .collect();
    (last_seq, messages)
}
