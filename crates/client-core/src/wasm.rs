use orch_protocol::events::{ActiveTurnSnapshot, ChatEvent, SessionRecord, SessionStreamEvent};
use orch_protocol::views::AttachmentView;
use serde::Serialize;
use serde_wasm_bindgen::Serializer;
use wasm_bindgen::prelude::*;

use crate::reducer::{
    apply_event_to_snapshot, reduce_records, snapshot_to_active_turn, SessionLogState,
};

fn to_js<T: Serialize>(value: &T) -> Result<JsValue, JsValue> {
    value
        .serialize(&Serializer::json_compatible())
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub struct WasmSessionState {
    inner: SessionLogState,
}

impl Default for WasmSessionState {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl WasmSessionState {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            inner: SessionLogState::default(),
        }
    }

    pub fn reset(&mut self) -> Result<JsValue, JsValue> {
        to_js(&self.inner.reset())
    }

    #[wasm_bindgen(js_name = resetPatch)]
    pub fn reset_patch(&self) -> Result<JsValue, JsValue> {
        to_js(&self.inner.reset_patch())
    }

    #[wasm_bindgen(js_name = viewState)]
    pub fn view_state(&self) -> Result<JsValue, JsValue> {
        to_js(&self.inner.view_state())
    }

    #[wasm_bindgen(js_name = sessionId)]
    pub fn session_id(&self) -> String {
        self.inner.session_id.clone()
    }

    #[wasm_bindgen(js_name = lastSeq)]
    pub fn last_seq(&self) -> f64 {
        self.inner.last_seq as f64
    }

    #[wasm_bindgen(js_name = earliestSeq)]
    pub fn earliest_seq(&self) -> Option<f64> {
        self.inner.earliest_seq.map(|v| v as f64)
    }

    #[wasm_bindgen(js_name = hasMore)]
    pub fn has_more(&self) -> bool {
        self.inner.has_more
    }

    #[wasm_bindgen(js_name = loadPage)]
    pub fn load_page(
        &mut self,
        session_id: String,
        records: JsValue,
        has_more: bool,
        earliest_seq: Option<f64>,
    ) -> Result<JsValue, JsValue> {
        let parsed: Vec<SessionRecord> = serde_wasm_bindgen::from_value(records)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let patch = self.inner.load_page(
            session_id,
            parsed,
            has_more,
            earliest_seq.map(|v| v as i64),
        );
        to_js(&patch)
    }

    #[wasm_bindgen(js_name = prependPage)]
    pub fn prepend_page(
        &mut self,
        older: JsValue,
        has_more: bool,
        earliest_seq: Option<f64>,
    ) -> Result<JsValue, JsValue> {
        let parsed: Vec<SessionRecord> = serde_wasm_bindgen::from_value(older)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let patch = self
            .inner
            .prepend_page(parsed, has_more, earliest_seq.map(|v| v as i64));
        to_js(&patch)
    }

    #[wasm_bindgen(js_name = beginOptimisticTurn)]
    pub fn begin_optimistic_turn(
        &mut self,
        run_id: String,
        text: String,
        attachments: JsValue,
    ) -> Result<JsValue, JsValue> {
        let parsed: Vec<AttachmentView> = serde_wasm_bindgen::from_value(attachments)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        to_js(&self.inner.begin_optimistic_turn(run_id, &text, parsed))
    }

    #[wasm_bindgen(js_name = abortOptimisticTurn)]
    pub fn abort_optimistic_turn(&mut self) -> Result<JsValue, JsValue> {
        to_js(&self.inner.abort_optimistic_turn())
    }

    #[wasm_bindgen(js_name = setTailError)]
    pub fn set_tail_error(&mut self, message: String) -> Result<JsValue, JsValue> {
        to_js(&self.inner.set_tail_error(message))
    }

    #[wasm_bindgen(js_name = applyStreamEvent)]
    pub fn apply_stream_event(&mut self, event: JsValue) -> Result<JsValue, JsValue> {
        let parsed: SessionStreamEvent = serde_wasm_bindgen::from_value(event)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        to_js(&self.inner.apply_stream_event(&parsed))
    }

    #[wasm_bindgen(js_name = applyStreamEventJson)]
    pub fn apply_stream_event_json(&mut self, raw_json: &str) -> Result<JsValue, JsValue> {
        let parsed: SessionStreamEvent =
            serde_json::from_str(raw_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        to_js(&self.inner.apply_stream_event(&parsed))
    }
}

#[wasm_bindgen(js_name = reduceRecords)]
pub fn reduce_records_js(records: JsValue) -> Result<JsValue, JsValue> {
    let parsed: Vec<SessionRecord> =
        serde_wasm_bindgen::from_value(records).map_err(|e| JsValue::from_str(&e.to_string()))?;
    to_js(&reduce_records(&parsed))
}

#[wasm_bindgen(js_name = applyEventToSnapshot)]
pub fn apply_event_to_snapshot_js(snapshot: JsValue, event: JsValue) -> Result<JsValue, JsValue> {
    let mut snap: ActiveTurnSnapshot =
        serde_wasm_bindgen::from_value(snapshot).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let ev: ChatEvent =
        serde_wasm_bindgen::from_value(event).map_err(|e| JsValue::from_str(&e.to_string()))?;
    apply_event_to_snapshot(&mut snap, &ev);
    to_js(&snap)
}

#[wasm_bindgen(js_name = snapshotToActiveTurn)]
pub fn snapshot_to_active_turn_js(snapshot: JsValue) -> Result<JsValue, JsValue> {
    let snap: ActiveTurnSnapshot =
        serde_wasm_bindgen::from_value(snapshot).map_err(|e| JsValue::from_str(&e.to_string()))?;
    to_js(&snapshot_to_active_turn(&snap))
}
