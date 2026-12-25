use std::collections::HashSet;
use std::sync::RwLock;

use orch_protocol::{
    InteractionDto, InteractionStatus, RunInfoDto, RunStatus, ThreadSnapshotResponseDto,
    ThreadStatusDto, TimelineBlockBody, TimelineBlockDto, UserEventDto, UserEventPayload,
    WorkedItemDto, WorkedToolCallStatus,
};

use crate::models::{ClientTimelineRow, is_write_tool_name};

#[derive(Debug, Default, Clone)]
struct TimelineState {
    thread_id: String,
    blocks: Vec<TimelineBlockDto>,
    active_run: Option<RunInfoDto>,
    pending_interactions: Vec<InteractionDto>,
    task_status: Option<ThreadStatusDto>,
    prompt_tokens: i64,
    cached_tokens: i64,
    total_input_tokens: i64,
    total_output_tokens: i64,
    total_reasoning_tokens: i64,
    total_cached_tokens: i64,
    context_window: i64,
}

impl TimelineState {
    fn upsert_block(&mut self, block: TimelineBlockDto) {
        if let Some(idx) = self.blocks.iter().position(|b| b.id == block.id) {
            self.blocks[idx] = block;
        } else {
            self.blocks.push(block);
        }
    }

    fn upsert_worked_item(&mut self, block_id: &str, item: WorkedItemDto) {
        if let Some(block) = self.blocks.iter_mut().find(|b| b.id == block_id)
            && let TimelineBlockBody::Worked { items } = &mut block.body
        {
            let target_id = item.id().to_string();
            if let Some(pos) = items.iter().position(|i| i.id() == target_id) {
                items[pos] = item;
            } else {
                items.push(item);
            }
        }
    }

    fn append_block_delta(&mut self, block_id: &str, delta: &str) {
        if let Some(block) = self.blocks.iter_mut().find(|b| b.id == block_id)
            && let TimelineBlockBody::Response { text } = &mut block.body
        {
            text.push_str(delta);
        }
    }

    fn append_worked_item_delta(&mut self, block_id: &str, item_id: &str, delta: &str) {
        if let Some(block) = self.blocks.iter_mut().find(|b| b.id == block_id)
            && let TimelineBlockBody::Worked { items } = &mut block.body
            && let Some(WorkedItemDto::Thought(t)) = items.iter_mut().find(|i| i.id() == item_id)
        {
            t.text.push_str(delta);
        }
    }

    fn finalize_run(&mut self, run: RunInfoDto) {
        let is_active = self.active_run.as_ref().is_some_and(|r| r.id == run.id);
        if is_active {
            if matches!(
                run.status,
                RunStatus::Completed | RunStatus::Failed | RunStatus::Cancelled
            ) {
                self.active_run = None;
            } else {
                self.active_run = Some(run.clone());
            }
        }
        if matches!(
            run.status,
            RunStatus::Completed | RunStatus::Failed | RunStatus::Cancelled
        ) {
            self.pending_interactions.retain(|i| i.run_id != run.id);
        }
    }
}

#[must_use]
pub fn project_timeline_rows(
    blocks: &[TimelineBlockDto],
    active_run_id: Option<&str>,
) -> Vec<ClientTimelineRow> {
    let mut rows = Vec::new();
    let mut idx = 0;

    let collect_turn_writes = |start_idx: usize| -> (String, Vec<String>) {
        let run_id = blocks[start_idx].run_id.clone();
        let mut seen = HashSet::new();
        let mut files = Vec::new();
        let mut j = start_idx;
        while j < blocks.len() && blocks[j].run_id == run_id {
            if let TimelineBlockBody::Worked { items } = &blocks[j].body {
                for item in items {
                    if let WorkedItemDto::ToolCall(tc) = item
                        && is_write_tool_name(&tc.tool_name)
                        && tc.status == WorkedToolCallStatus::Completed
                        && let Some(path) = tc.display.full_path.as_ref()
                        && seen.insert(path.clone())
                    {
                        files.push(path.clone());
                    }
                }
            }
            j += 1;
        }
        (run_id, files)
    };

    while idx < blocks.len() {
        let block = &blocks[idx];
        match &block.body {
            TimelineBlockBody::User { text, attachments } => {
                rows.push(ClientTimelineRow::User {
                    key: format!("user:{}", block.id),
                    block_id: block.id.clone(),
                    run_id: block.run_id.clone(),
                    text: text.clone(),
                    attachments: attachments.clone(),
                    created_at: block.started_at,
                });
                idx += 1;
            }
            TimelineBlockBody::Compaction { .. } => {
                rows.push(ClientTimelineRow::Compaction {
                    key: format!("compaction:{}", block.id),
                    block: block.clone(),
                });
                idx += 1;
            }
            TimelineBlockBody::Worked { .. } => {
                let run_id = block.run_id.clone();
                let mut combined_items = Vec::new();
                let started_at = block.started_at;
                let mut finished_at = block.finished_at;
                let mut total_duration_ms = block.duration_ms;
                let mut live =
                    block.finished_at.is_none() && active_run_id == Some(run_id.as_str());
                let first_id = block.id.clone();

                while idx < blocks.len()
                    && blocks[idx].run_id == run_id
                    && matches!(blocks[idx].body, TimelineBlockBody::Worked { .. })
                {
                    let b = &blocks[idx];
                    if let TimelineBlockBody::Worked { items } = &b.body {
                        combined_items.extend(items.clone());
                    }
                    finished_at = b.finished_at;
                    if b.finished_at.is_none() && active_run_id == Some(run_id.as_str()) {
                        live = true;
                    }
                    total_duration_ms = match (b.finished_at, total_duration_ms) {
                        (Some(end), _) => Some((end - started_at).max(0)),
                        (None, Some(d)) => Some(d),
                        (None, None) => b.duration_ms,
                    };
                    idx += 1;
                }

                let has_failure = combined_items.iter().any(|item| {
                    matches!(
                        item,
                        WorkedItemDto::ToolCall(tc)
                            if matches!(
                                tc.status,
                                WorkedToolCallStatus::Error | WorkedToolCallStatus::Denied
                            )
                    )
                });
                if !combined_items.is_empty() || live {
                    rows.push(ClientTimelineRow::Work {
                        key: format!("work:{first_id}"),
                        run_id,
                        items: combined_items,
                        started_at,
                        finished_at,
                        duration_ms: total_duration_ms,
                        live,
                        has_failure,
                    });
                }
            }
            TimelineBlockBody::Response { text } => {
                let run_id = block.run_id.clone();
                let streaming =
                    block.finished_at.is_none() && active_run_id == Some(run_id.as_str());
                let next_is_same_run = blocks
                    .get(idx + 1)
                    .is_some_and(|next| next.run_id == run_id);
                let is_last_in_turn = !next_is_same_run;
                rows.push(ClientTimelineRow::Assistant {
                    key: format!("assistant:{}", block.id),
                    block_id: block.id.clone(),
                    run_id: run_id.clone(),
                    text: text.clone(),
                    streaming,
                    is_last_in_turn,
                });
                if is_last_in_turn && !streaming {
                    let turn_start = blocks[..=idx]
                        .iter()
                        .rposition(|b| b.run_id != run_id)
                        .map_or(0, |pos| pos + 1);
                    let (r_id, files) = collect_turn_writes(turn_start);
                    if !files.is_empty() {
                        rows.push(ClientTimelineRow::ChangedFiles {
                            key: format!("changed:{r_id}:{}", block.id),
                            run_id: r_id,
                            files,
                        });
                    }
                }
                idx += 1;
            }
        }
    }

    rows
}

#[cfg_attr(not(target_arch = "wasm32"), derive(uniffi::Object))]
pub struct TimelineEngine {
    inner: RwLock<TimelineState>,
}

impl Default for TimelineEngine {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
impl TimelineEngine {
    #[cfg_attr(not(target_arch = "wasm32"), uniffi::constructor)]
    #[must_use]
    pub fn new() -> Self {
        Self {
            inner: RwLock::new(TimelineState::default()),
        }
    }

    pub fn load_snapshot(&self, snapshot: ThreadSnapshotResponseDto) {
        if let Ok(mut state) = self.inner.write() {
            state.thread_id = snapshot.thread.id;
            state.blocks = snapshot.blocks;
            state.active_run = snapshot.active_run;
            state.pending_interactions = snapshot.pending_interactions;
            state.task_status = snapshot.thread.task_status;
            state.prompt_tokens = snapshot.thread.last_prompt_tokens;
            state.cached_tokens = snapshot.thread.last_cached_tokens;
            state.total_input_tokens = snapshot.thread.total_input_tokens;
            state.total_output_tokens = snapshot.thread.total_output_tokens;
            state.total_reasoning_tokens = snapshot.thread.total_reasoning_tokens;
            state.total_cached_tokens = snapshot.thread.total_cached_tokens;
        }
    }

    pub fn clear(&self) {
        if let Ok(mut state) = self.inner.write() {
            *state = TimelineState::default();
        }
    }

    pub fn append_optimistic_run(&self, run: RunInfoDto, user_block: TimelineBlockDto) {
        if let Ok(mut state) = self.inner.write() {
            state.thread_id = run.thread_id.clone();
            state.active_run = Some(run);
            state.upsert_block(user_block);
        }
    }

    pub fn apply_event(&self, event: UserEventDto) -> bool {
        let Ok(mut state) = self.inner.write() else {
            return false;
        };
        let active_id = state.thread_id.clone();
        match event.payload {
            UserEventPayload::RunStarted { thread_id, run } if thread_id == active_id => {
                state.active_run = Some(run);
                true
            }
            UserEventPayload::RunFinished { thread_id, run } if thread_id == active_id => {
                state.finalize_run(run);
                true
            }
            UserEventPayload::BlockStarted { thread_id, block }
            | UserEventPayload::BlockFinished { thread_id, block }
            | UserEventPayload::CompactionStarted { thread_id, block }
            | UserEventPayload::CompactionFinished { thread_id, block }
                if thread_id == active_id =>
            {
                state.upsert_block(block);
                true
            }
            UserEventPayload::BlockDelta {
                thread_id,
                block_id,
                delta,
                ..
            } if thread_id == active_id => {
                state.append_block_delta(&block_id, &delta);
                true
            }
            UserEventPayload::WorkedItemStarted {
                thread_id,
                block_id,
                item,
                ..
            }
            | UserEventPayload::WorkedItemFinished {
                thread_id,
                block_id,
                item,
                ..
            } if thread_id == active_id => {
                state.upsert_worked_item(&block_id, item);
                true
            }
            UserEventPayload::WorkedItemDelta {
                thread_id,
                block_id,
                item_id,
                delta,
                ..
            } if thread_id == active_id => {
                state.append_worked_item_delta(&block_id, &item_id, &delta);
                true
            }
            UserEventPayload::InteractionRequired {
                thread_id,
                interaction,
            } if thread_id == active_id => {
                if let Some(pos) = state
                    .pending_interactions
                    .iter()
                    .position(|i| i.id == interaction.id)
                {
                    state.pending_interactions[pos] = interaction;
                } else if interaction.status == InteractionStatus::Pending {
                    state.pending_interactions.push(interaction);
                }
                true
            }
            UserEventPayload::InteractionResolved {
                thread_id,
                interaction,
            } if thread_id == active_id => {
                state
                    .pending_interactions
                    .retain(|i| i.id != interaction.id);
                true
            }
            UserEventPayload::UsageUpdated {
                thread_id,
                prompt_tokens,
                cached_tokens,
                total_input_tokens,
                total_output_tokens,
                total_reasoning_tokens,
                total_cached_tokens,
                context_window,
            } if thread_id == active_id => {
                state.prompt_tokens = prompt_tokens;
                state.cached_tokens = cached_tokens;
                state.total_input_tokens = total_input_tokens;
                state.total_output_tokens = total_output_tokens;
                state.total_reasoning_tokens = total_reasoning_tokens;
                state.total_cached_tokens = total_cached_tokens;
                state.context_window = context_window;
                true
            }
            UserEventPayload::StatusUpdated { thread_id, status } if thread_id == active_id => {
                state.task_status = status;
                true
            }
            _ => false,
        }
    }

    #[must_use]
    pub fn blocks(&self) -> Vec<TimelineBlockDto> {
        self.inner
            .read()
            .map(|state| state.blocks.clone())
            .unwrap_or_default()
    }

    #[must_use]
    pub fn active_run(&self) -> Option<RunInfoDto> {
        self.inner
            .read()
            .ok()
            .and_then(|state| state.active_run.clone())
    }

    #[must_use]
    pub fn pending_interactions(&self) -> Vec<InteractionDto> {
        self.inner
            .read()
            .map(|state| state.pending_interactions.clone())
            .unwrap_or_default()
    }

    #[must_use]
    pub fn task_status(&self) -> Option<ThreadStatusDto> {
        self.inner
            .read()
            .ok()
            .and_then(|state| state.task_status.clone())
    }

    #[must_use]
    pub fn rows(&self) -> Vec<ClientTimelineRow> {
        self.inner
            .read()
            .map(|state| {
                let active_id = state.active_run.as_ref().map(|r| r.id.as_str());
                project_timeline_rows(&state.blocks, active_id)
            })
            .unwrap_or_default()
    }
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn client_project_timeline_rows(
    blocks: Vec<TimelineBlockDto>,
    active_run_id: Option<String>,
) -> Vec<ClientTimelineRow> {
    project_timeline_rows(&blocks, active_run_id.as_deref())
}
