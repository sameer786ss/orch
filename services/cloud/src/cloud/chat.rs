use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::response::Response;
use axum::{Extension, Json};
use dashmap::mapref::entry::Entry;
use futures::future::join_all;
use orch_protocol::events::BlobRef;
use orch_protocol::models::{CloudCancelRequest, CloudChatStreamRequest, OkResponse};
use orchharness::backend::{SessionStore, SummarizerBackend, WebSearchBackend, WorkspaceOps};
use orchharness::connectors::ConnectorManager;
use orchharness::events::{ChatEvent, EventSink};
use orchharness::llm::{
    build_agent, build_client_with_http, build_user_message, parse_thinking_effort, run_chat,
    AgentInputs, ChatRun, Effort, RunOutcome, RunParams,
};
use orchharness::media::{is_pdf_extension, is_raster_extension};
use orchharness::models::{resolve_static_model, ModelInfo};
use orchharness::persistence::AttachmentRef;
use orchharness::skills::load_embedded_skills;
use orchharness::tools::ToolContext;
use serde::Deserialize;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::cloud::blobs;
use crate::cloud::e2b::{CloudWorkspaceOps, SandboxLease};
use crate::cloud::owned_session;
use crate::cloud::runs::{self, LiveRun};
use crate::cloud::store::{workspace_doc_id, Acquire, Beat, CloudSessionRecord, CloudSessionStore};
use crate::cloud::workspace::{self, CloudWorkspace};
use crate::local::composio::InProcessComposioTransport;
use crate::local::tavily::InProcessWebSearchBackend;
use crate::local::v1internal::{self, InProcessSummarizerBackend, V1InternalHttp};
use crate::shared::auth::VerifiedUser;
use crate::shared::config::{self, CLOUD_WORKSPACE_PREFIX};
use crate::shared::error::{ApiError, ApiResult};
use crate::shared::extract::{ApiJson, ApiPath, ApiQuery};
use crate::shared::sse::sse_response_bytes;
use crate::shared::util::{now_ms, safe_file_name};
use crate::state::ServerState;

const FINISHED_RUN_TTL_SECS: u64 = 120;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamSessionQuery {
    after_seq: Option<i64>,
}

struct CloudEventSink {
    run: Arc<LiveRun>,
    file_index_cache: moka::future::Cache<String, Arc<Vec<orch_protocol::models::CloudFileEntry>>>,
    workspace_doc_id: String,
}

impl EventSink for CloudEventSink {
    fn send(&self, event: ChatEvent) {
        if matches!(event, ChatEvent::FileWritten { .. }) {
            let cache = self.file_index_cache.clone();
            let key = self.workspace_doc_id.clone();
            tokio::spawn(async move {
                cache.invalidate(&key).await;
            });
        }
        self.run.push_event(event);
    }
}

fn run_active() -> ApiError {
    ApiError::conflict("A run is already active for this session.").with_code("RUN_ACTIVE")
}

struct HeartbeatGuard {
    stop: CancellationToken,
    handle: Option<JoinHandle<()>>,
}

impl HeartbeatGuard {
    fn spawn(state: ServerState, session_id: String, run: Arc<LiveRun>) -> Self {
        let stop = CancellationToken::new();
        let stop_child = stop.clone();
        let handle = tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(config::HEARTBEAT_SECS));
            ticker.tick().await;
            loop {
                tokio::select! {
                    biased;
                    _ = stop_child.cancelled() => return,
                    _ = run.cancel.cancelled() => return,
                    _ = ticker.tick() => {
                        match state.db.heartbeat(&session_id, &run.run_id).await {
                            Ok(Beat::Lost) => {
                                run.cancel.cancel();
                                return;
                            }
                            Ok(Beat::Alive { cancel_requested }) => {
                                if cancel_requested {
                                    run.cancel.cancel();
                                    return;
                                }
                            }
                            Err(error) => {
                                tracing::warn!(session = %session_id, %error, "heartbeat failed");
                            }
                        }
                    }
                }
            }
        });
        Self {
            stop,
            handle: Some(handle),
        }
    }

    async fn shutdown(&mut self) {
        self.stop.cancel();
        if let Some(handle) = self.handle.take() {
            let _ = handle.await;
        }
    }
}

impl Drop for HeartbeatGuard {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

#[utoipa::path(
    post,
    path = "/cloud/chat/cancel",
    request_body = CloudCancelRequest,
    responses((status = 200, body = OkResponse))
)]
pub async fn cancel(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiJson(request): ApiJson<CloudCancelRequest>,
) -> ApiResult<Json<OkResponse>> {
    let record = owned_session(&state, &request.session_id, &user)
        .await?
        .ok_or_else(|| ApiError::not_found("session not found"))?;
    let live = state
        .active_runs
        .get(&request.session_id)
        .map(|entry| entry.value().clone())
        .filter(|run| !run.is_finished());
    if let Some(run) = live {
        run.cancel.cancel();
    } else if record.is_running(now_ms()) {
        state.db.request_cancel(&request.session_id).await?;
    }
    Ok(Json(OkResponse { ok: true }))
}

#[utoipa::path(
    get,
    path = "/cloud/sessions/{id}/stream",
    params(
        ("id" = String, Path, description = "Session ID"),
        ("afterSeq" = Option<i64>, Query, description = "Resume after sequence number")
    ),
    responses((status = 200, description = "SSE stream of SessionStreamEvent", content_type = "text/event-stream"))
)]
pub async fn stream_session(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiPath(session_id): ApiPath<String>,
    ApiQuery(query): ApiQuery<StreamSessionQuery>,
) -> ApiResult<Response> {
    if state.is_draining() {
        return Err(ApiError::unavailable("Server is restarting, please reconnect"));
    }
    owned_session(&state, &session_id, &user)
        .await?
        .ok_or_else(|| ApiError::not_found("session not found"))?;
    let after_seq = query.after_seq.unwrap_or(0).max(0);
    Ok(sse_response_bytes(runs::spawn_session_stream(
        state,
        session_id,
        after_seq,
    )))
}

fn resolve_workspace(
    request: &CloudChatStreamRequest,
    existing: Option<&CloudSessionRecord>,
) -> ApiResult<CloudWorkspace> {
    let req_ws = request.workspace.trim();
    match existing {
        Some(record) => {
            if !req_ws.is_empty() && req_ws != record.workspace_path {
                return Err(ApiError::bad_request(
                    "Conversation belongs to a different project workspace.",
                ));
            }
            workspace::normalize(&record.workspace_path)
        }
        None => {
            if !req_ws.starts_with(CLOUD_WORKSPACE_PREFIX) {
                return Err(ApiError::bad_request("A cloud project workspace is required."));
            }
            workspace::normalize(req_ws)
        }
    }
}

async fn stage_blob_attachments(
    state: &ServerState,
    user_id: &str,
    lease: &SandboxLease,
    run_id: &str,
    attachments: &[BlobRef],
) -> ApiResult<(Vec<AttachmentRef>, Vec<String>)> {
    if attachments.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }
    let loaded = blobs::load_user_blobs(state, user_id, attachments).await?;
    let run_prefix = &run_id[..run_id.len().min(8)];

    let mut pending = Vec::with_capacity(loaded.len());
    for (index, (blob_ref, bytes)) in loaded.into_iter().enumerate() {
        let safe = safe_file_name(&blob_ref.name);
        let remote_path = format!("{}/{}-{}-{}", config::UPLOAD_DIR, run_prefix, index, safe);
        let ext = orchharness::util::lowercase_extension_str(&safe);
        let is_image = is_raster_extension(&ext);
        let is_pdf = is_pdf_extension(&ext);
        let is_text = !is_image && !is_pdf && !orchharness::util::looks_binary(&bytes);
        let attachable = is_image || is_pdf || is_text;
        pending.push((blob_ref, remote_path, bytes, is_image, attachable));
    }

    let manager = lease.manager.clone();
    let conn = lease.conn.clone();
    let uploaded = join_all(pending.into_iter().map(
        |(blob_ref, path, bytes, is_image, attachable)| {
            let manager = manager.clone();
            let conn = conn.clone();
            async move {
                let result = manager.write_bytes(&conn, &path, &bytes).await;
                (blob_ref, path, bytes, is_image, attachable, result)
            }
        },
    ))
    .await;

    let mut refs = Vec::new();
    let mut notes = Vec::new();
    for (blob_ref, remote_path, bytes, is_image, attachable, result) in uploaded {
        result?;
        if attachable {
            refs.push(AttachmentRef {
                path: remote_path,
                name: blob_ref.name,
                is_image,
                blob_id: Some(blob_ref.blob_id),
                sha256: Some(blob_ref.sha256),
                mime_type: Some(blob_ref.mime_type),
                size_bytes: Some(blob_ref.size_bytes),
                width: blob_ref.width,
                height: blob_ref.height,
                raw_bytes: Some(bytes.to_vec()),
            });
        } else {
            notes.push(format!("Attached binary file uploaded to {remote_path}"));
        }
    }

    Ok((refs, notes))
}

fn spawn_title(
    state: ServerState,
    user_id: String,
    workspace: String,
    session_id: String,
    prompt: String,
) {
    tokio::spawn(async move {
        let Ok(title) = v1internal::generate_title(&state, &user_id, &prompt).await else {
            return;
        };
        let trimmed = title.trim();
        if trimmed.is_empty() {
            return;
        }
        let clipped = orchharness::util::truncate_chars(trimmed, 120).to_string();
        if let Err(error) = state.db.set_session_title(&session_id, &clipped).await {
            tracing::warn!(session = %session_id, %error, "failed to store session title");
            return;
        }
        let last_seq = state
            .db
            .get_session(&session_id)
            .await
            .ok()
            .flatten()
            .map(|r| r.last_seq())
            .unwrap_or(0);
        let running = state
            .active_runs
            .get(&session_id)
            .is_some_and(|r| !r.is_finished());
        state.user_events.emit_session_changed(
            &user_id,
            session_id,
            workspace,
            running,
            Some(clipped),
            last_seq,
            now_ms(),
        );
    });
}

#[utoipa::path(
    post,
    path = "/cloud/chat/stream",
    request_body = CloudChatStreamRequest,
    responses((status = 200, description = "SSE stream of SessionStreamEvent", content_type = "text/event-stream"))
)]
pub async fn stream(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiJson(request): ApiJson<CloudChatStreamRequest>,
) -> ApiResult<Response> {
    if state.is_draining() {
        return Err(ApiError::unavailable("Server is restarting, please retry"));
    }
    if !orchharness::session::is_safe_session_id(&request.session_id) {
        return Err(ApiError::bad_request("Invalid sessionId"));
    }
    let model = resolve_static_model(&request.model)
        .map(|m| m.to_model_info())
        .ok_or_else(|| ApiError::bad_request(format!("Unsupported model: {}", request.model)))?;
    let thinking_effort = parse_thinking_effort(&request.thinking_effort, &model)
        .map_err(ApiError::bad_request)?;
    if request.prompt.trim().is_empty() && request.attachments.is_empty() {
        return Err(ApiError::bad_request(
            "a prompt or at least one attachment is required",
        ));
    }

    let (existing, _) = tokio::try_join!(
        owned_session(&state, &request.session_id, &user),
        state.require_budget(&user.id),
    )?;
    let workspace = resolve_workspace(&request, existing.as_ref())?;
    let initial_seq = existing.as_ref().map(|r| r.last_seq()).unwrap_or(0);

    let idempotency_key = request
        .idempotency_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let run = LiveRun::new(
        uuid::Uuid::new_v4().to_string(),
        initial_seq,
        idempotency_key.clone(),
    );

    let attach_idempotent = match state.active_runs.entry(request.session_id.clone()) {
        Entry::Occupied(mut occupied) => {
            let current = occupied.get().clone();
            if let Some(ref key) = idempotency_key {
                if current.idempotency_key.as_deref() == Some(key.as_str()) {
                    true
                } else {
                    if !current.is_finished() {
                        return Err(run_active());
                    }
                    occupied.insert(run.clone());
                    false
                }
            } else {
                if !current.is_finished() {
                    return Err(run_active());
                }
                occupied.insert(run.clone());
                false
            }
        }
        Entry::Vacant(slot) => {
            slot.insert(run.clone());
            false
        }
    };
    if attach_idempotent {
        return Ok(sse_response_bytes(runs::spawn_session_stream(
            state,
            request.session_id,
            initial_seq.saturating_sub(1).max(0),
        )));
    }

    let session_id = request.session_id.clone();
    let outcome = supervise_turn(
        &state,
        request,
        &user,
        &workspace,
        &model,
        thinking_effort,
        &run,
    )
    .await;
    if outcome.is_err() {
        run.finish();
        state
            .active_runs
            .remove_if(&session_id, |_, entry| entry.run_id == run.run_id);
    }
    outcome
}

async fn supervise_turn(
    state: &ServerState,
    request: CloudChatStreamRequest,
    user: &VerifiedUser,
    workspace: &CloudWorkspace,
    model: &ModelInfo,
    thinking_effort: Effort,
    run: &Arc<LiveRun>,
) -> ApiResult<Response> {
    let (record, created) = state
        .db
        .ensure_session(
            &request.session_id,
            &workspace.uri,
            &user.id,
            &workspace.repo_url,
            &model.id,
        )
        .await?;

    // Acquire DB lease BEFORE acquiring sandbox or starting any agent work.
    match state
        .db
        .acquire_run(&request.session_id, &run.run_id)
        .await?
    {
        Acquire::Acquired => {}
        Acquire::Busy => {
            if created {
                let _ = state.db.delete_session_atomic(&request.session_id).await;
            }
            return Err(run_active());
        }
    }

    let heartbeat = HeartbeatGuard::spawn(state.clone(), request.session_id.clone(), run.clone());
    let session_id = request.session_id.clone();

    let launch_res = launch_supervised(
        state,
        request,
        user,
        workspace,
        model,
        thinking_effort,
        run,
        &record,
        heartbeat,
    )
    .await;

    match launch_res {
        Ok(resp) => Ok(resp),
        Err((err, mut hb)) => {
            hb.shutdown().await;
            if let Err(rel_err) = state.db.release_run(&session_id, &run.run_id).await {
                tracing::warn!(session = %session_id, %rel_err, "failed to release run after startup failure");
            }
            if created {
                if let Err(del_err) = state.db.delete_session_atomic(&session_id).await {
                    tracing::warn!(session = %session_id, %del_err, "failed to remove unstarted session");
                }
            }
            Err(err)
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn launch_supervised(
    state: &ServerState,
    mut request: CloudChatStreamRequest,
    user: &VerifiedUser,
    workspace: &CloudWorkspace,
    model: &ModelInfo,
    thinking_effort: Effort,
    run: &Arc<LiveRun>,
    record: &CloudSessionRecord,
    heartbeat: HeartbeatGuard,
) -> Result<Response, (ApiError, HeartbeatGuard)> {
    macro_rules! try_with_hb {
        ($expr:expr, $hb:expr) => {
            match $expr {
                Ok(v) => v,
                Err(e) => return Err((e.into(), $hb)),
            }
        };
    }

    let lease = Arc::new(try_with_hb!(
        state.sandbox_manager.acquire(&user.id, workspace).await,
        heartbeat
    ));
    let (attachment_refs, extra_notes) = try_with_hb!(
        stage_blob_attachments(state, &user.id, &lease, &run.run_id, &request.attachments).await,
        heartbeat
    );
    request.attachments.clear();

    let ws_doc_id = workspace_doc_id(&user.id, &workspace.uri);
    let ops: Arc<dyn WorkspaceOps> = Arc::new(CloudWorkspaceOps {
        lease: lease.clone(),
        repo_dir: workspace.repo_dir.clone(),
        cmd_mgr: state.sandbox_manager.cmd_mgr.clone(),
        file_index_cache: state.file_index_cache.clone(),
        workspace_doc_id: ws_doc_id.clone(),
    });

    let effective_prompt = if extra_notes.is_empty() {
        request.prompt.clone()
    } else if request.prompt.trim().is_empty() {
        extra_notes
            .iter()
            .map(|n| format!("[{n}]"))
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        format!(
            "{}\n\n{}",
            request.prompt,
            extra_notes
                .iter()
                .map(|n| format!("[{n}]"))
                .collect::<Vec<_>>()
                .join("\n")
        )
    };

    let built = try_with_hb!(
        build_user_message(
            ops.as_ref(),
            &effective_prompt,
            &attachment_refs,
            model.supports_images(),
        )
        .await
        .map_err(ApiError::bad_request),
        heartbeat
    );

    let prepared_connectors = if request.active_connectors.is_empty() {
        None
    } else {
        let transport = Arc::new(InProcessComposioTransport {
            state: state.clone(),
            user_id: user.id.clone(),
        });
        let manager = ConnectorManager::new_with_shared_caches(
            transport,
            user.id.clone(),
            state.connector_specs_cache.clone(),
            state.connector_catalog_cache.clone(),
            state.connector_accounts_cache.clone(),
        );
        Some(try_with_hb!(
            manager
                .prepare(&request.active_connectors)
                .await
                .map_err(|e| ApiError::bad_request(e.to_string())),
            heartbeat
        ))
    };

    let store: Arc<dyn SessionStore> = Arc::new(CloudSessionStore::new(
        state.db.clone(),
        state.storage.for_session(&request.session_id),
    ));
    let summarizer: Arc<dyn SummarizerBackend> = Arc::new(InProcessSummarizerBackend {
        state: state.clone(),
        user_id: user.id.clone(),
    });
    let web_search: Arc<dyn WebSearchBackend> = Arc::new(InProcessWebSearchBackend {
        state: state.clone(),
        user_id: user.id.clone(),
    });
    let event_sink: Arc<dyn EventSink> = Arc::new(CloudEventSink {
        run: run.clone(),
        file_index_cache: state.file_index_cache.clone(),
        workspace_doc_id: ws_doc_id,
    });

    let chat = try_with_hb!(
        ChatRun::begin(RunParams {
            session_id: &request.session_id,
            run_id: &run.run_id,
            store,
            summarizer,
            event_sink: event_sink.clone(),
            model,
            cancel: run.cancel.clone(),
        })
        .await
        .map_err(|e| ApiError::internal(e.to_string())),
        heartbeat
    );

    if record.title.is_empty() && !request.prompt.trim().is_empty() {
        spawn_title(
            state.clone(),
            user.id.clone(),
            workspace.uri.clone(),
            request.session_id.clone(),
            request.prompt.clone(),
        );
    }

    let env_note = lease
        .manager
        .inspect_environment(&lease.conn, &workspace.repo_dir)
        .await;

    let (connectors, connector_tools) = match prepared_connectors {
        Some(c) => (c.connectors, c.tools),
        None => (Vec::new(), Vec::new()),
    };

    let client = build_client_with_http(
        "https://v1internal.local",
        V1InternalHttp {
            state: state.clone(),
            user_id: user.id.clone(),
        },
    );

    let tools_ctx = ToolContext {
        ops: ops.clone(),
        web_search,
        event_sink: event_sink.clone(),
        run_id: run.run_id.clone(),
        supports_images: model.supports_images(),
    };

    let skills = load_embedded_skills();
    let agent = build_agent(AgentInputs {
        client: &client,
        model,
        tools: &tools_ctx,
        workspace: Some(&workspace.repo_dir),
        environment_note: Some(&env_note),
        connectors,
        connector_tools,
        thinking_effort,
        skills,
    })
    .await;

    if !built.notes.is_empty() {
        event_sink.send(ChatEvent::notice(built.notes.join("\n")));
    }

    try_with_hb!(
        chat.persist_user_event(&built.history_event)
            .await
            .map_err(|e| ApiError::internal(e.to_string())),
        heartbeat
    );

    let base_seq = state
        .db
        .get_session(&request.session_id)
        .await
        .ok()
        .flatten()
        .map(|r| r.last_seq())
        .unwrap_or(record.last_seq());
    run.set_base_seq(base_seq);

    let title_opt = (!record.title.is_empty()).then(|| record.title.clone());
    state.user_events.emit_session_changed(
        &user.id,
        request.session_id.clone(),
        workspace.uri.clone(),
        true,
        title_opt,
        base_seq,
        now_ms(),
    );

    let prompt_msg = built.message.clone();
    let state_bg = state.clone();
    let session_id_bg = request.session_id.clone();
    let user_id_bg = user.id.clone();
    let workspace_uri_bg = workspace.uri.clone();
    let run_bg = run.clone();

    tokio::spawn(async move {
        let mut heartbeat = heartbeat;
        let _keep_lease = lease;

        let cancel_ops = ops.clone();
        let cancel_run_id = run_bg.run_id.clone();
        let cancel_tok = run_bg.cancel.clone();
        let cancel_watcher = tokio::spawn(async move {
            cancel_tok.cancelled().await;
            cancel_ops.cancel_run_commands(&cancel_run_id).await;
        });

        let result = run_chat(agent, &chat, built).await;
        let outcome = result.outcome.clone();

        cancel_watcher.abort();
        ops.cleanup_foreground_commands(&run_bg.run_id).await;

        if let Err(error) = chat.finish(&prompt_msg, result).await {
            tracing::error!(session = %session_id_bg, error = %error, "failed to save cloud conversation");
        }

        match outcome {
            RunOutcome::Completed => {}
            RunOutcome::Cancelled => {
                event_sink.send(ChatEvent::Cancelled);
            }
            RunOutcome::Failed(message) => {
                event_sink.send(ChatEvent::error(message));
            }
        }
        event_sink.send(ChatEvent::Done);

        if let Err(error) = state_bg
            .db
            .release_run(&session_id_bg, &run_bg.run_id)
            .await
        {
            tracing::warn!(session = %session_id_bg, %error, "failed to release cloud run");
        }

        // Explicitly stop and join the heartbeat task on every completion path.
        heartbeat.shutdown().await;

        let updated = state_bg
            .db
            .get_session(&session_id_bg)
            .await
            .ok()
            .flatten();
        let final_seq = updated.as_ref().map(|r| r.last_seq()).unwrap_or(base_seq);
        let final_title = updated
            .as_ref()
            .filter(|r| !r.title.is_empty())
            .map(|r| r.title.clone());
        run_bg.mark_committed(final_seq);

        state_bg.user_events.emit_session_changed(
            &user_id_bg,
            session_id_bg.clone(),
            workspace_uri_bg,
            false,
            final_title,
            final_seq,
            now_ms(),
        );

        let runs_map = state_bg.active_runs.clone();
        let sid = session_id_bg;
        let rid = run_bg.run_id.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(FINISHED_RUN_TTL_SECS)).await;
            runs_map.remove_if(&sid, |_, entry| entry.run_id == rid);
        });
    });

    Ok(sse_response_bytes(runs::spawn_session_stream(
        state.clone(),
        request.session_id,
        record.last_seq(),
    )))
}
