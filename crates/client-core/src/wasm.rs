use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use futures::channel::mpsc;
use futures::{SinkExt, StreamExt};
use gloo_net::websocket::futures::WebSocket;
use gloo_net::websocket::Message as WsMessage;
use orch_protocol::events::{
    DictationEvent, SessionPageRequest, SessionStreamEvent, UserEvent,
};
use orch_protocol::models::{CloudChatStreamRequest, ConnectorDto};
use orch_protocol::views::AttachmentView;
use serde::Serialize;
use serde_json::json;
use serde_wasm_bindgen::Serializer;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::spawn_local;

use crate::auth;
use crate::error::ClientError;
use crate::http::{OrchHttpClient, StreamCancel};
use crate::reducer::{SessionEpoch, SessionLogState};

fn to_js<T: Serialize>(value: &T) -> Result<JsValue, JsValue> {
    value
        .serialize(&Serializer::json_compatible())
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

fn err_js(err: ClientError) -> JsValue {
    JsValue::from_str(&err.message)
}

enum TermCmd {
    Input(Vec<u8>),
    Resize(u16, u16),
    Close,
}

enum DictCmd {
    Pcm(Vec<u8>),
    Stop,
    Cancel,
}

#[derive(Clone)]
struct InnerClient {
    cloud_http: OrchHttpClient,
    cloud_token: Rc<RefCell<String>>,
    local_http: Rc<RefCell<Option<OrchHttpClient>>>,
    local_token: Rc<RefCell<String>>,
    epoch: Rc<SessionEpoch>,
    session: Rc<RefCell<SessionLogState>>,
    stream_cancel: Rc<RefCell<Option<StreamCancel>>>,
    cloud_events_cancel: Rc<RefCell<Option<StreamCancel>>>,
    local_events_cancel: Rc<RefCell<Option<StreamCancel>>>,
    terminals: Rc<RefCell<HashMap<String, mpsc::UnboundedSender<TermCmd>>>>,
    dictation: Rc<RefCell<Option<mpsc::UnboundedSender<DictCmd>>>>,
}

impl InnerClient {
    fn target(&self, target: &str) -> Result<(OrchHttpClient, String), ClientError> {
        if target == "local" {
            let http = self
                .local_http
                .borrow()
                .clone()
                .ok_or_else(|| ClientError::other("Local workspace runtime is not connected"))?;
            let token = self.local_token.borrow().clone();
            Ok((http, token))
        } else {
            let token = self.cloud_token.borrow().clone();
            Ok((self.cloud_http.clone(), token))
        }
    }

    fn cloud_token_string(&self) -> Result<String, ClientError> {
        let t = self.cloud_token.borrow().clone();
        if t.is_empty() {
            Err(ClientError::http(401, None, "Authentication required".into()))
        } else {
            Ok(t)
        }
    }
}

#[wasm_bindgen]
pub struct WasmOrchClient {
    inner: InnerClient,
}

#[wasm_bindgen]
impl WasmOrchClient {
    #[wasm_bindgen(constructor)]
    pub fn new(gateway_base_url: String) -> Result<WasmOrchClient, JsValue> {
        let cloud_http = OrchHttpClient::new(gateway_base_url).map_err(err_js)?;
        Ok(Self {
            inner: InnerClient {
                cloud_http,
                cloud_token: Rc::new(RefCell::new(String::new())),
                local_http: Rc::new(RefCell::new(None)),
                local_token: Rc::new(RefCell::new(String::new())),
                epoch: Rc::new(SessionEpoch::default()),
                session: Rc::new(RefCell::new(SessionLogState::default())),
                stream_cancel: Rc::new(RefCell::new(None)),
                cloud_events_cancel: Rc::new(RefCell::new(None)),
                local_events_cancel: Rc::new(RefCell::new(None)),
                terminals: Rc::new(RefCell::new(HashMap::new())),
                dictation: Rc::new(RefCell::new(None)),
            },
        })
    }

    #[wasm_bindgen(js_name = setCloudToken)]
    pub fn set_cloud_token(&self, token: String) {
        *self.inner.cloud_token.borrow_mut() = token;
    }

    #[wasm_bindgen(js_name = setLocalOrchd)]
    pub fn set_local_orchd(&self, base_url: String, token: String) -> Result<(), JsValue> {
        let gw = self.inner.cloud_http.gateway_base_url().to_string();
        let local = OrchHttpClient::with_orchd(gw, base_url).map_err(err_js)?;
        *self.inner.local_http.borrow_mut() = Some(local);
        *self.inner.local_token.borrow_mut() = token;
        Ok(())
    }

    #[wasm_bindgen(js_name = clearLocalOrchd)]
    pub fn clear_local_orchd(&self) {
        *self.inner.local_http.borrow_mut() = None;
        self.inner.local_token.borrow_mut().clear();
    }

    #[wasm_bindgen(js_name = generatePkce)]
    pub fn generate_pkce(&self) -> Result<JsValue, JsValue> {
        to_js(&auth::generate_pkce().map_err(err_js)?)
    }

    #[wasm_bindgen(js_name = buildSigninUrl)]
    pub fn build_signin_url(
        &self,
        web_base: String,
        platform: String,
        redirect_uri: String,
        code_challenge: String,
        state: String,
    ) -> Result<String, JsValue> {
        auth::build_signin_url(&web_base, &platform, &redirect_uri, &code_challenge, &state)
            .map_err(err_js)
    }

    #[wasm_bindgen(js_name = exchangeAuthCode)]
    pub async fn exchange_auth_code(
        &self,
        code: String,
        code_verifier: String,
    ) -> Result<JsValue, JsValue> {
        let resp = auth::exchange_handoff_code(
            self.inner.cloud_http.raw_client(),
            self.inner.cloud_http.gateway_base_url(),
            &code,
            &code_verifier,
        )
        .await
        .map_err(err_js)?;
        to_js(&resp)
    }

    #[wasm_bindgen(js_name = refreshAuthToken)]
    pub async fn refresh_auth_token(
        &self,
        firebase_api_key: String,
        refresh_token: String,
    ) -> Result<JsValue, JsValue> {
        let resp = auth::refresh_firebase_id_token(
            self.inner.cloud_http.raw_client(),
            &firebase_api_key,
            &refresh_token,
        )
        .await
        .map_err(err_js)?;
        to_js(&resp)
    }

    #[wasm_bindgen(js_name = jwtExpiry)]
    pub fn jwt_expiry(&self, token: String) -> Option<f64> {
        auth::jwt_expiry_secs(&token).map(|v| v as f64)
    }

    pub async fn bootstrap(&self) -> Result<JsValue, JsValue> {
        let token = self.inner.cloud_token_string().map_err(err_js)?;
        let data = self.inner.cloud_http.bootstrap(&token).await.map_err(err_js)?;
        to_js(&data)
    }

    pub async fn budget(&self) -> Result<JsValue, JsValue> {
        let token = self.inner.cloud_token_string().map_err(err_js)?;
        let data = self.inner.cloud_http.budget(&token).await.map_err(err_js)?;
        to_js(&data)
    }

    #[wasm_bindgen(js_name = connectorsList)]
    pub async fn connectors_list(&self) -> Result<JsValue, JsValue> {
        let token = self.inner.cloud_token_string().map_err(err_js)?;
        let (catalog, accounts) = futures::try_join!(
            self.inner.cloud_http.composio_catalog(&token),
            self.inner.cloud_http.composio_accounts(&token),
        )
        .map_err(err_js)?;
        let active: std::collections::HashSet<String> = accounts
            .into_iter()
            .filter(|a| a.status.is_empty() || a.status.eq_ignore_ascii_case("ACTIVE"))
            .map(|a| a.toolkit.to_ascii_lowercase())
            .collect();
        let list: Vec<ConnectorDto> = catalog
            .into_iter()
            .map(|c| {
                let connected = active.contains(&c.id.to_ascii_lowercase());
                ConnectorDto {
                    id: c.id,
                    name: c.name,
                    description: c.description,
                    category: c.category,
                    icon_url: c.icon_url,
                    connected,
                    tool_count: c.tool_count,
                }
            })
            .collect();
        to_js(&list)
    }

    #[wasm_bindgen(js_name = connectorConnect)]
    pub async fn connector_connect(&self, toolkit: String, platform: String) -> Result<String, JsValue> {
        let token = self.inner.cloud_token_string().map_err(err_js)?;
        self.inner
            .cloud_http
            .composio_connect(&token, &toolkit, &platform)
            .await
            .map_err(err_js)
    }

    #[wasm_bindgen(js_name = connectorDisconnect)]
    pub async fn connector_disconnect(&self, toolkit: String) -> Result<(), JsValue> {
        let token = self.inner.cloud_token_string().map_err(err_js)?;
        let accounts = self
            .inner
            .cloud_http
            .composio_accounts(&token)
            .await
            .map_err(err_js)?;
        for acc in accounts
            .into_iter()
            .filter(|a| a.toolkit.eq_ignore_ascii_case(&toolkit))
        {
            self.inner
                .cloud_http
                .composio_disconnect(&token, &acc.id)
                .await
                .map_err(err_js)?;
        }
        Ok(())
    }

    #[wasm_bindgen(js_name = projectsList)]
    pub async fn projects_list(&self, target: String) -> Result<JsValue, JsValue> {
        let (http, token) = self.inner.target(&target).map_err(err_js)?;
        to_js(&http.cloud_projects(&token).await.map_err(err_js)?)
    }

    #[wasm_bindgen(js_name = projectCreate)]
    pub async fn project_create(
        &self,
        target: String,
        name: String,
        path: Option<String>,
        repo_url: Option<String>,
    ) -> Result<JsValue, JsValue> {
        let (http, token) = self.inner.target(&target).map_err(err_js)?;
        let created = http
            .create_cloud_project(&token, &name, path, repo_url)
            .await
            .map_err(err_js)?;
        to_js(&created)
    }

    #[wasm_bindgen(js_name = projectDelete)]
    pub async fn project_delete(&self, target: String, project_id: String) -> Result<(), JsValue> {
        let (http, token) = self.inner.target(&target).map_err(err_js)?;
        http.delete_cloud_project(&token, &project_id).await.map_err(err_js)
    }

    #[wasm_bindgen(js_name = sessionsList)]
    pub async fn sessions_list(
        &self,
        target: String,
        workspace: Option<String>,
        limit: Option<u32>,
        cursor: Option<String>,
    ) -> Result<JsValue, JsValue> {
        let (http, token) = self.inner.target(&target).map_err(err_js)?;
        let req = SessionPageRequest {
            workspace,
            limit: limit.map(|v| v as usize),
            cursor,
        };
        to_js(&http.cloud_sessions(&token, &req).await.map_err(err_js)?)
    }

    #[wasm_bindgen(js_name = sessionDelete)]
    pub async fn session_delete(&self, target: String, session_id: String) -> Result<(), JsValue> {
        let (http, token) = self.inner.target(&target).map_err(err_js)?;
        http.delete_cloud_session(&token, &session_id).await.map_err(err_js)
    }

    #[wasm_bindgen(js_name = sessionReset)]
    pub fn session_reset(&self) -> Result<JsValue, JsValue> {
        self.inner.epoch.next();
        if let Some(c) = self.inner.stream_cancel.borrow_mut().take() {
            c.cancel();
        }
        to_js(&self.inner.session.borrow_mut().reset())
    }

    #[wasm_bindgen(js_name = sessionViewState)]
    pub fn session_view_state(&self) -> Result<JsValue, JsValue> {
        to_js(&self.inner.session.borrow().view_state())
    }

    #[wasm_bindgen(js_name = sessionLoad)]
    pub async fn session_load(
        &self,
        target: String,
        session_id: String,
        limit: u32,
    ) -> Result<JsValue, JsValue> {
        let epoch = self.inner.epoch.next();
        if let Some(c) = self.inner.stream_cancel.borrow_mut().take() {
            c.cancel();
        }
        let (http, token) = self.inner.target(&target).map_err(err_js)?;
        let page = http
            .cloud_session_history(&token, &session_id, limit as usize, None)
            .await
            .map_err(err_js)?;
        let mut st = self.inner.session.borrow_mut();
        if !self.inner.epoch.is_current(epoch) {
            return to_js(&st.reset_patch());
        }
        to_js(&st.load_page(session_id, page.records, page.has_more, page.earliest_seq))
    }

    #[wasm_bindgen(js_name = sessionLoadEarlier)]
    pub async fn session_load_earlier(
        &self,
        target: String,
        session_id: String,
        limit: u32,
    ) -> Result<JsValue, JsValue> {
        let epoch = self.inner.epoch.current();
        let before = self.inner.session.borrow().earliest_seq;
        let Some(before_seq) = before else {
            return to_js(&orch_protocol::views::SessionPatch::HistoryPrepended {
                messages: Vec::new(),
                has_more: false,
                earliest_seq: None,
            });
        };
        let (http, token) = self.inner.target(&target).map_err(err_js)?;
        let page = http
            .cloud_session_history(&token, &session_id, limit as usize, Some(before_seq))
            .await
            .map_err(err_js)?;
        let mut st = self.inner.session.borrow_mut();
        if !self.inner.epoch.is_current(epoch) {
            return to_js(&orch_protocol::views::SessionPatch::HistoryPrepended {
                messages: Vec::new(),
                has_more: st.has_more,
                earliest_seq: st.earliest_seq,
            });
        }
        to_js(&st.prepend_page(page.records, page.has_more, page.earliest_seq))
    }

    #[wasm_bindgen(js_name = beginOptimisticTurn)]
    pub fn begin_optimistic_turn(
        &self,
        run_id: String,
        text: String,
        attachments: JsValue,
    ) -> Result<JsValue, JsValue> {
        let parsed: Vec<AttachmentView> = serde_wasm_bindgen::from_value(attachments)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        to_js(
            &self
                .inner
                .session
                .borrow_mut()
                .begin_optimistic_turn(run_id, &text, parsed),
        )
    }

    #[wasm_bindgen(js_name = abortOptimisticTurn)]
    pub fn abort_optimistic_turn(&self) -> Result<JsValue, JsValue> {
        to_js(&self.inner.session.borrow_mut().abort_optimistic_turn())
    }

    #[wasm_bindgen(js_name = setTailError)]
    pub fn set_tail_error(&self, message: String) -> Result<JsValue, JsValue> {
        to_js(&self.inner.session.borrow_mut().set_tail_error(message))
    }

    #[wasm_bindgen(js_name = stopSessionStream)]
    pub fn stop_session_stream(&self) {
        if let Some(c) = self.inner.stream_cancel.borrow_mut().take() {
            c.cancel();
        }
    }

    #[wasm_bindgen(js_name = chatCancel)]
    pub async fn chat_cancel(&self, target: String, session_id: String) -> Result<(), JsValue> {
        let (http, token) = self.inner.target(&target).map_err(err_js)?;
        http.cancel_cloud_chat(&token, &session_id).await.map_err(err_js)
    }

    #[wasm_bindgen(js_name = chatSend)]
    pub async fn chat_send(
        &self,
        target: String,
        request: JsValue,
        on_patch: js_sys::Function,
        on_error: js_sys::Function,
    ) -> Result<(), JsValue> {
        let req: CloudChatStreamRequest = serde_wasm_bindgen::from_value(request)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let epoch = self.inner.epoch.current();
        let cancel = StreamCancel::new();
        if let Some(prev) = self.inner.stream_cancel.borrow_mut().replace(cancel.clone()) {
            prev.cancel();
        }
        let after_seq = self.inner.session.borrow().last_seq;
        let (http, _) = self.inner.target(&target).map_err(err_js)?;
        let inner = self.inner.clone();
        let tgt = target.clone();
        let outcome = http
            .start_cloud_chat(
                || {
                    let i = inner.clone();
                    let t = tgt.clone();
                    async move { i.target(&t).map(|(_, tok)| tok) }
                },
                &req,
                after_seq,
                cancel,
                |ev| Self::apply_event(&self.inner, epoch, ev, &on_patch),
            )
            .await;
        if let Err(err) = outcome {
            if self.inner.epoch.is_current(epoch) {
                let _ = on_error.call1(&JsValue::NULL, &JsValue::from_str(&err.message));
            }
            return Err(err_js(err));
        }
        Ok(())
    }

    #[wasm_bindgen(js_name = chatFollow)]
    pub async fn chat_follow(
        &self,
        target: String,
        session_id: String,
        on_patch: js_sys::Function,
        on_error: js_sys::Function,
    ) -> Result<(), JsValue> {
        let epoch = self.inner.epoch.current();
        let cancel = StreamCancel::new();
        if let Some(prev) = self.inner.stream_cancel.borrow_mut().replace(cancel.clone()) {
            prev.cancel();
        }
        let after_seq = self.inner.session.borrow().last_seq;
        let (http, _) = self.inner.target(&target).map_err(err_js)?;
        let inner = self.inner.clone();
        let tgt = target.clone();
        let outcome = http
            .follow_cloud_session(
                || {
                    let i = inner.clone();
                    let t = tgt.clone();
                    async move { i.target(&t).map(|(_, tok)| tok) }
                },
                &session_id,
                after_seq,
                cancel,
                |ev| Self::apply_event(&self.inner, epoch, ev, &on_patch),
            )
            .await;
        if let Err(err) = outcome {
            if self.inner.epoch.is_current(epoch) {
                let _ = on_error.call1(&JsValue::NULL, &JsValue::from_str(&err.message));
            }
            return Err(err_js(err));
        }
        Ok(())
    }

    #[wasm_bindgen(js_name = userEventsStart)]
    pub fn user_events_start(&self, target: String, on_event: js_sys::Function) -> Result<(), JsValue> {
        self.user_events_stop(target.clone());
        let (http, _) = self.inner.target(&target).map_err(err_js)?;
        let cancel = StreamCancel::new();
        if target == "local" {
            *self.inner.local_events_cancel.borrow_mut() = Some(cancel.clone());
        } else {
            *self.inner.cloud_events_cancel.borrow_mut() = Some(cancel.clone());
        }
        let inner = self.inner.clone();
        spawn_local(async move {
            http.run_user_events_loop(
                || {
                    let i = inner.clone();
                    let t = target.clone();
                    async move { i.target(&t).map(|(_, tok)| tok) }
                },
                cancel,
                move |event: UserEvent| {
                    if !matches!(event, UserEvent::Heartbeat) {
                        if let Ok(val) = to_js(&event) {
                            let _ = on_event.call1(&JsValue::NULL, &val);
                        }
                    }
                },
            )
            .await;
        });
        Ok(())
    }

    #[wasm_bindgen(js_name = userEventsStop)]
    pub fn user_events_stop(&self, target: String) {
        let slot = if target == "local" {
            &self.inner.local_events_cancel
        } else {
            &self.inner.cloud_events_cancel
        };
        if let Some(c) = slot.borrow_mut().take() {
            c.cancel();
        }
    }

    #[wasm_bindgen(js_name = filesList)]
    pub async fn files_list(
        &self,
        target: String,
        workspace: String,
        query: String,
        limit: u32,
    ) -> Result<JsValue, JsValue> {
        let (http, token) = self.inner.target(&target).map_err(err_js)?;
        let data = http
            .cloud_files_list(&token, &workspace, &query, limit as usize)
            .await
            .map_err(err_js)?;
        to_js(&data)
    }

    #[wasm_bindgen(js_name = filesTree)]
    pub async fn files_tree(
        &self,
        target: String,
        workspace: String,
        path: String,
    ) -> Result<JsValue, JsValue> {
        let (http, token) = self.inner.target(&target).map_err(err_js)?;
        let data = http
            .cloud_files_tree(&token, &workspace, &path)
            .await
            .map_err(err_js)?;
        to_js(&data)
    }

    #[wasm_bindgen(js_name = fileReadText)]
    pub async fn file_read_text(
        &self,
        target: String,
        workspace: String,
        path: String,
    ) -> Result<JsValue, JsValue> {
        let (http, token) = self.inner.target(&target).map_err(err_js)?;
        let data = http
            .cloud_file_text(&token, &workspace, &path)
            .await
            .map_err(err_js)?;
        to_js(&data)
    }

    #[wasm_bindgen(js_name = fileReadBinary)]
    pub async fn file_read_binary(
        &self,
        target: String,
        workspace: String,
        path: String,
    ) -> Result<js_sys::Uint8Array, JsValue> {
        let (http, token) = self.inner.target(&target).map_err(err_js)?;
        let bytes = http
            .cloud_file_binary(&token, &workspace, &path)
            .await
            .map_err(err_js)?;
        Ok(js_sys::Uint8Array::from(bytes.as_slice()))
    }

    #[wasm_bindgen(js_name = blobUpload)]
    pub async fn blob_upload(
        &self,
        target: String,
        bytes: Vec<u8>,
        mime_type: String,
        name: String,
    ) -> Result<JsValue, JsValue> {
        let (http, token) = self.inner.target(&target).map_err(err_js)?;
        let data = http
            .upload_blob_bytes(&token, bytes, &mime_type, &name)
            .await
            .map_err(err_js)?;
        to_js(&data)
    }

    #[wasm_bindgen(js_name = blobDownload)]
    pub async fn blob_download(
        &self,
        target: String,
        blob_id: String,
    ) -> Result<js_sys::Uint8Array, JsValue> {
        let (http, token) = self.inner.target(&target).map_err(err_js)?;
        let bytes = http
            .download_blob_bytes(&token, &blob_id)
            .await
            .map_err(err_js)?;
        Ok(js_sys::Uint8Array::from(bytes.as_slice()))
    }

    #[wasm_bindgen(js_name = terminalOpen)]
    pub async fn terminal_open(
        &self,
        target: String,
        id: String,
        workspace: String,
        cols: u16,
        rows: u16,
        on_event: js_sys::Function,
    ) -> Result<(), JsValue> {
        self.terminal_close(id.clone());
        let (http, token) = self.inner.target(&target).map_err(err_js)?;
        let ticket = http.issue_terminal_ticket(&token).await.map_err(err_js)?;
        let url = http
            .terminal_ws_url(&workspace, cols, rows, &ticket)
            .map_err(err_js)?;
        let ws = WebSocket::open(&url).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let (mut write, mut read) = ws.split();
        let (tx, mut rx) = mpsc::unbounded::<TermCmd>();
        self.inner.terminals.borrow_mut().insert(id.clone(), tx);

        let terminals = self.inner.terminals.clone();
        spawn_local(async move {
            let writer = async {
                while let Some(cmd) = rx.next().await {
                    match cmd {
                        TermCmd::Input(bytes) => {
                            if write.send(WsMessage::Bytes(bytes)).await.is_err() {
                                break;
                            }
                        }
                        TermCmd::Resize(c, r) => {
                            let msg = json!({ "type": "resize", "cols": c, "rows": r }).to_string();
                            if write.send(WsMessage::Text(msg)).await.is_err() {
                                break;
                            }
                        }
                        TermCmd::Close => {
                            let _ = write.send(WsMessage::Text(r#"{"type":"close"}"#.into())).await;
                            break;
                        }
                    }
                }
            };
            let reader = async {
                while let Some(frame) = read.next().await {
                    match frame {
                        Ok(WsMessage::Bytes(bytes)) => {
                            let arr = js_sys::Uint8Array::from(bytes.as_slice());
                            let _ = on_event.call2(&JsValue::NULL, &JsValue::from_str("data"), &arr);
                        }
                        Ok(WsMessage::Text(text)) => {
                            let _ = on_event.call2(
                                &JsValue::NULL,
                                &JsValue::from_str("text"),
                                &JsValue::from_str(&text),
                            );
                        }
                        Err(err) => {
                            let _ = on_event.call2(&JsValue::NULL, &JsValue::from_str("error"), &JsValue::from_str(&err.to_string()));
                            break;
                        }
                    }
                }
            };
            futures::pin_mut!(writer, reader);
            futures::future::select(writer, reader).await;
            terminals.borrow_mut().remove(&id);
            let _ = on_event.call2(&JsValue::NULL, &JsValue::from_str("exit"), &JsValue::NULL);
        });
        Ok(())
    }

    #[wasm_bindgen(js_name = terminalWrite)]
    pub fn terminal_write(&self, id: String, data: Vec<u8>) {
        if let Some(tx) = self.inner.terminals.borrow().get(&id) {
            let _ = tx.unbounded_send(TermCmd::Input(data));
        }
    }

    #[wasm_bindgen(js_name = terminalResize)]
    pub fn terminal_resize(&self, id: String, cols: u16, rows: u16) {
        if let Some(tx) = self.inner.terminals.borrow().get(&id) {
            let _ = tx.unbounded_send(TermCmd::Resize(cols, rows));
        }
    }

    #[wasm_bindgen(js_name = terminalClose)]
    pub fn terminal_close(&self, id: String) {
        if let Some(tx) = self.inner.terminals.borrow_mut().remove(&id) {
            let _ = tx.unbounded_send(TermCmd::Close);
        }
    }

    #[wasm_bindgen(js_name = dictationStart)]
    pub async fn dictation_start(
        &self,
        lang: String,
        on_event: js_sys::Function,
    ) -> Result<(), JsValue> {
        self.dictation_cancel();
        let token = self.inner.cloud_token_string().map_err(err_js)?;
        let ticket = self
            .inner
            .cloud_http
            .issue_transcribe_ticket(&token)
            .await
            .map_err(err_js)?;
        let url = self
            .inner
            .cloud_http
            .transcribe_ws_url(Some(&ticket), &lang)
            .map_err(err_js)?;
        let ws = WebSocket::open(&url).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let (mut write, mut read) = ws.split();
        let (tx, mut rx) = mpsc::unbounded::<DictCmd>();
        *self.inner.dictation.borrow_mut() = Some(tx);

        let slot = self.inner.dictation.clone();
        spawn_local(async move {
            let ended = Rc::new(RefCell::new(false));
            let ended_w = ended.clone();
            let ended_r = ended.clone();
            let writer = async {
                while let Some(cmd) = rx.next().await {
                    match cmd {
                        DictCmd::Pcm(bytes) => {
                            if !bytes.is_empty() && write.send(WsMessage::Bytes(bytes)).await.is_err() {
                                break;
                            }
                        }
                        DictCmd::Stop => {
                            let _ = write.send(WsMessage::Text(r#"{"type":"stop"}"#.into())).await;
                            let timeout = gloo_timers::future::TimeoutFuture::new(3_000);
                            let cancel_wait = async {
                                while let Some(next_cmd) = rx.next().await {
                                    if matches!(next_cmd, DictCmd::Cancel) {
                                        *ended_w.borrow_mut() = true;
                                        break;
                                    }
                                }
                            };
                            futures::pin_mut!(timeout, cancel_wait);
                            futures::future::select(timeout, cancel_wait).await;
                            break;
                        }
                        DictCmd::Cancel => {
                            *ended_w.borrow_mut() = true;
                            break;
                        }
                    }
                }
            };
            let reader = async {
                while let Some(frame) = read.next().await {
                    match frame {
                        Ok(WsMessage::Text(text)) => {
                            if let Ok(ev) = serde_json::from_str::<DictationEvent>(&text) {
                                let terminal = matches!(
                                    ev,
                                    DictationEvent::Stopped | DictationEvent::Error { .. }
                                );
                                if terminal {
                                    *ended_r.borrow_mut() = true;
                                }
                                if let Ok(val) = to_js(&ev) {
                                    let _ = on_event.call1(&JsValue::NULL, &val);
                                }
                                if terminal {
                                    break;
                                }
                            }
                        }
                        Ok(WsMessage::Bytes(_)) => {}
                        Err(err) => {
                            *ended_r.borrow_mut() = true;
                            if let Ok(val) = to_js(&DictationEvent::Error {
                                message: err.to_string(),
                            }) {
                                let _ = on_event.call1(&JsValue::NULL, &val);
                            }
                            break;
                        }
                    }
                }
            };
            futures::pin_mut!(writer, reader);
            futures::future::select(writer, reader).await;
            let _ = slot.borrow_mut().take();
            if !*ended.borrow() {
                if let Ok(val) = to_js(&DictationEvent::Stopped) {
                    let _ = on_event.call1(&JsValue::NULL, &val);
                }
            }
        });
        Ok(())
    }

    #[wasm_bindgen(js_name = dictationPushPcm)]
    pub fn dictation_push_pcm(&self, pcm16: Vec<u8>) {
        if let Some(tx) = self.inner.dictation.borrow().as_ref() {
            let _ = tx.unbounded_send(DictCmd::Pcm(pcm16));
        }
    }

    #[wasm_bindgen(js_name = dictationStop)]
    pub fn dictation_stop(&self) {
        if let Some(tx) = self.inner.dictation.borrow().as_ref() {
            let _ = tx.unbounded_send(DictCmd::Stop);
        }
    }

    #[wasm_bindgen(js_name = dictationCancel)]
    pub fn dictation_cancel(&self) {
        if let Some(tx) = self.inner.dictation.borrow_mut().take() {
            let _ = tx.unbounded_send(DictCmd::Cancel);
        }
    }
}

impl WasmOrchClient {
    fn apply_event(
        inner: &InnerClient,
        epoch: u64,
        ev: SessionStreamEvent,
        on_patch: &js_sys::Function,
    ) -> bool {
        if !inner.epoch.is_current(epoch) {
            return false;
        }
        let outcome = inner.session.borrow_mut().apply_stream_event(&ev);
        for patch in outcome.patches {
            if let Ok(val) = to_js(&patch) {
                let _ = on_patch.call1(&JsValue::NULL, &val);
            }
        }
        outcome.needs_resync
    }
}
