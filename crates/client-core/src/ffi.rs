use std::time::Instant;

use orch_protocol::events::{SessionRecordPage, SessionStreamEvent};
use orch_protocol::views::{AttachmentView, SessionPatch, SessionViewState};
use parking_lot::Mutex;

use crate::auth::{self, PkceChallenge};
use crate::error::ClientError;
use crate::reducer::{ApplyOutcome, SessionLogState};

pub use crate::terminal_vt::{VtRow, VtSnapshot, VtSpan, VtTerminal};

const TEXT_DELTA_COALESCE_WINDOW_MS: u128 = 24;

#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum OrchCoreError {
    #[error("{detail}")]
    Api {
        status: Option<u16>,
        code: Option<String>,
        detail: String,
    },
}

impl From<ClientError> for OrchCoreError {
    fn from(err: ClientError) -> Self {
        Self::Api {
            status: err.status,
            code: err.code,
            detail: err.message,
        }
    }
}

#[uniffi::export]
pub fn auth_generate_pkce() -> Result<PkceChallenge, OrchCoreError> {
    Ok(auth::generate_pkce()?)
}

#[uniffi::export]
pub fn auth_build_signin_url(
    web_base: String,
    platform: String,
    redirect_uri: String,
    code_challenge: String,
    state: String,
) -> Result<String, OrchCoreError> {
    Ok(auth::build_signin_url(
        &web_base,
        &platform,
        &redirect_uri,
        &code_challenge,
        &state,
    )?)
}

#[uniffi::export]
pub fn auth_jwt_expiry(token: String) -> Option<i64> {
    auth::jwt_expiry_secs(&token)
}

#[derive(Default)]
struct PendingDelta {
    run_id: String,
    rev: u64,
    item_id: String,
    is_reasoning: bool,
    delta: String,
    first_at: Option<Instant>,
}

impl PendingDelta {
    fn take_patch(&mut self) -> Option<SessionPatch> {
        self.first_at.take()?;
        Some(SessionPatch::ActiveTextAppended {
            run_id: std::mem::take(&mut self.run_id),
            rev: self.rev,
            item_id: std::mem::take(&mut self.item_id),
            is_reasoning: self.is_reasoning,
            delta: std::mem::take(&mut self.delta),
        })
    }

    fn coalesce(&mut self, patch: SessionPatch, out: &mut Vec<SessionPatch>) {
        match patch {
            SessionPatch::ActiveTextAppended {
                run_id,
                rev,
                item_id,
                is_reasoning,
                delta,
            } => {
                let can_merge = self.first_at.is_some()
                    && self.run_id == run_id
                    && self.item_id == item_id
                    && self.is_reasoning == is_reasoning;
                if can_merge {
                    self.rev = rev;
                    self.delta.push_str(&delta);
                    if self
                        .first_at
                        .is_some_and(|t| t.elapsed().as_millis() >= TEXT_DELTA_COALESCE_WINDOW_MS)
                    {
                        if let Some(flushed) = self.take_patch() {
                            out.push(flushed);
                        }
                    }
                } else {
                    if let Some(flushed) = self.take_patch() {
                        out.push(flushed);
                    }
                    self.run_id = run_id;
                    self.rev = rev;
                    self.item_id = item_id;
                    self.is_reasoning = is_reasoning;
                    self.delta = delta;
                    self.first_at = Some(Instant::now());
                }
            }
            other => {
                if let Some(flushed) = self.take_patch() {
                    out.push(flushed);
                }
                out.push(other);
            }
        }
    }
}

struct ReducerInner {
    state: SessionLogState,
    coalescer: PendingDelta,
}

#[derive(uniffi::Object)]
pub struct SyncSessionReducer {
    inner: Mutex<ReducerInner>,
}

impl Default for SyncSessionReducer {
    fn default() -> Self {
        Self::new()
    }
}

#[uniffi::export]
impl SyncSessionReducer {
    #[uniffi::constructor]
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(ReducerInner {
                state: SessionLogState::default(),
                coalescer: PendingDelta::default(),
            }),
        }
    }

    pub fn reset(&self) -> SessionPatch {
        let mut inner = self.inner.lock();
        let _ = inner.coalescer.take_patch();
        inner.state.reset()
    }

    pub fn view_state(&self) -> SessionViewState {
        self.inner.lock().state.view_state()
    }

    pub fn last_seq(&self) -> i64 {
        self.inner.lock().state.last_seq
    }

    pub fn earliest_seq(&self) -> Option<i64> {
        self.inner.lock().state.earliest_seq
    }

    pub fn load_page_json(
        &self,
        session_id: String,
        page_json: String,
    ) -> Result<SessionPatch, OrchCoreError> {
        let page: SessionRecordPage = serde_json::from_str(&page_json)
            .map_err(|e| ClientError::other(format!("invalid session history JSON: {e}")))?;
        let mut inner = self.inner.lock();
        let _ = inner.coalescer.take_patch();
        Ok(inner
            .state
            .load_page(session_id, page.records, page.has_more, page.earliest_seq))
    }

    pub fn prepend_page_json(&self, page_json: String) -> Result<SessionPatch, OrchCoreError> {
        let page: SessionRecordPage = serde_json::from_str(&page_json)
            .map_err(|e| ClientError::other(format!("invalid history page JSON: {e}")))?;
        let mut inner = self.inner.lock();
        let _ = inner.coalescer.take_patch();
        Ok(inner
            .state
            .prepend_page(page.records, page.has_more, page.earliest_seq))
    }

    pub fn begin_optimistic_turn(
        &self,
        run_id: String,
        text: String,
        attachments: Vec<AttachmentView>,
    ) -> Vec<SessionPatch> {
        self.inner
            .lock()
            .state
            .begin_optimistic_turn(run_id, &text, attachments)
    }

    pub fn abort_optimistic_turn(&self) -> Vec<SessionPatch> {
        let mut inner = self.inner.lock();
        let _ = inner.coalescer.take_patch();
        inner.state.abort_optimistic_turn()
    }

    pub fn set_tail_error(&self, message: String) -> SessionPatch {
        self.inner.lock().state.set_tail_error(message)
    }

    pub fn apply_stream_event_json(
        &self,
        event_json: String,
    ) -> Result<ApplyOutcome, OrchCoreError> {
        let event: SessionStreamEvent = serde_json::from_str(&event_json)
            .map_err(|e| ClientError::other(format!("invalid stream event JSON: {e}")))?;
        let mut inner = self.inner.lock();
        let raw = inner.state.apply_stream_event(&event);
        let mut patches = Vec::with_capacity(raw.patches.len() + 1);
        for patch in raw.patches {
            inner.coalescer.coalesce(patch, &mut patches);
        }
        if raw.needs_resync {
            if let Some(flushed) = inner.coalescer.take_patch() {
                patches.push(flushed);
            }
        }
        Ok(ApplyOutcome {
            patches,
            needs_resync: raw.needs_resync,
        })
    }

    pub fn flush_pending(&self) -> Vec<SessionPatch> {
        let mut inner = self.inner.lock();
        inner.coalescer.take_patch().into_iter().collect()
    }
}
