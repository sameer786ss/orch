use std::sync::Arc;
use std::time::{Duration, Instant};

use dashmap::DashMap;
use orch_protocol::{
    InteractionDto, InteractionKind, OrchError, OrchResult, PushPlatform, PushRegisterRequestDto,
    RunInfoDto, RunStatus, ThreadStatusDto,
};
use orch_storage::{CloudStore, StoredPushEndpoint, StoredThreadRecord, UpsertPushEndpointInput};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use url::Url;
use web_push::{
    ContentEncoding, PartialVapidSignatureBuilder, SubscriptionInfo, VapidSignatureBuilder,
    WebPushMessageBuilder,
};

use crate::auth::CloudAuthService;

const FCM_SCOPE: &str = "https://www.googleapis.com/auth/firebase.messaging";
const WEB_PUSH_TTL_SECS: u32 = 60 * 60;
const PROGRESS_MIN_INTERVAL: Duration = Duration::from_secs(20);
/// Push services browsers subscribe through; anything else is refused to prevent SSRF.
const WEB_PUSH_HOST_SUFFIXES: &[&str] = &[
    "fcm.googleapis.com",
    "push.services.mozilla.com",
    "notify.windows.com",
    "push.apple.com",
];

#[derive(Debug, Clone)]
pub struct PushServiceConfig {
    pub project_id: String,
    pub vapid_public_key: String,
    pub vapid_private_key: String,
    pub vapid_subject: String,
}

struct PushInner {
    config: PushServiceConfig,
    store: CloudStore,
    auth: CloudAuthService,
    http: reqwest::Client,
    vapid: PartialVapidSignatureBuilder,
    last_progress: DashMap<String, Instant>,
}

/// Android FCM and Web Push delivery of run and interaction notifications.
#[derive(Clone)]
pub struct CloudPushService {
    inner: Arc<PushInner>,
}

impl std::fmt::Debug for CloudPushService {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CloudPushService")
            .field("project_id", &self.inner.config.project_id)
            .finish_non_exhaustive()
    }
}

enum SendError {
    /// The endpoint no longer exists; drop it.
    Gone,
    Other(String),
}

fn is_allowed_web_push_endpoint(endpoint: &str) -> bool {
    Url::parse(endpoint).is_ok_and(|url| {
        url.scheme() == "https"
            && url.host_str().is_some_and(|host| {
                WEB_PUSH_HOST_SUFFIXES
                    .iter()
                    .any(|suffix| host == *suffix || host.ends_with(&format!(".{suffix}")))
            })
    })
}

/// One notification: FCM data (string values, Android keys) and an optional Web Push payload.
struct Notification {
    fcm: Map<String, Value>,
    web: Option<Value>,
    high_priority: bool,
}

fn fcm_data(pairs: Vec<(&str, String)>) -> Map<String, Value> {
    pairs
        .into_iter()
        .map(|(k, v)| (k.to_string(), Value::String(v)))
        .collect()
}

impl CloudPushService {
    pub fn new(config: PushServiceConfig, store: CloudStore, auth: CloudAuthService) -> OrchResult<Self> {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| OrchError::internal(format!("Failed to build push HTTP client: {e}")))?;
        let vapid = VapidSignatureBuilder::from_base64_no_sub(&config.vapid_private_key)
            .map_err(|e| OrchError::internal(format!("Invalid VAPID private key: {e}")))?;
        Ok(Self {
            inner: Arc::new(PushInner {
                config,
                store,
                auth,
                http,
                vapid,
                last_progress: DashMap::new(),
            }),
        })
    }

    #[must_use]
    pub fn vapid_public_key(&self) -> &str {
        &self.inner.config.vapid_public_key
    }

    pub async fn register(&self, user_id: &str, body: PushRegisterRequestDto) -> OrchResult<()> {
        let (key_source, fcm_token, web_subscription) = match body.platform {
            PushPlatform::AndroidFcm => {
                let token = body
                    .fcm_token
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| OrchError::bad_request("fcmToken is required for android_fcm"))?;
                (format!("fcm:{token}"), Some(token.to_string()), None)
            }
            PushPlatform::WebPush => {
                let sub = body
                    .web_subscription
                    .ok_or_else(|| OrchError::bad_request("webSubscription is required for web_push"))?;
                if !is_allowed_web_push_endpoint(&sub.endpoint) {
                    return Err(OrchError::bad_request("Unsupported Web Push endpoint"));
                }
                let json = serde_json::to_value(&sub)
                    .map_err(|e| OrchError::internal(format!("Failed to encode subscription: {e}")))?;
                (format!("web:{}", sub.endpoint), None, Some(json))
            }
        };
        let id: String = Sha256::digest(key_source.as_bytes())
            .iter()
            .take(16)
            .map(|b| format!("{b:02x}"))
            .collect();
        self.inner
            .store
            .upsert_push_endpoint(&UpsertPushEndpointInput {
                id,
                user_id: user_id.to_string(),
                platform: body.platform,
                fcm_token,
                web_subscription,
                device_label: body.device_label,
            })
            .await
    }

    async fn send_fcm(&self, token: &str, notification: &Notification) -> Result<(), SendError> {
        let access_token = self
            .inner
            .auth
            .google_access_token(FCM_SCOPE)
            .await
            .map_err(|e| SendError::Other(e.to_string()))?;
        let mut message = json!({ "token": token, "data": notification.fcm });
        if notification.high_priority
            && let Some(obj) = message.as_object_mut()
        {
            obj.insert("android".to_string(), json!({ "priority": "HIGH" }));
        }
        let resp = self
            .inner
            .http
            .post(format!(
                "https://fcm.googleapis.com/v1/projects/{}/messages:send",
                self.inner.config.project_id
            ))
            .bearer_auth(&access_token)
            .json(&json!({ "message": message }))
            .send()
            .await
            .map_err(|e| SendError::Other(e.to_string()))?;
        if resp.status().is_success() {
            return Ok(());
        }
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if status == reqwest::StatusCode::NOT_FOUND || text.contains("UNREGISTERED") {
            return Err(SendError::Gone);
        }
        Err(SendError::Other(format!("FCM HTTP {status}: {text}")))
    }

    async fn send_web_push(&self, subscription: &Value, payload: &[u8]) -> Result<(), SendError> {
        let field = |pointer: &str| {
            subscription
                .pointer(pointer)
                .and_then(Value::as_str)
                .ok_or_else(|| SendError::Other(format!("Subscription is missing {pointer}")))
        };
        let info = SubscriptionInfo::new(field("/endpoint")?, field("/keys/p256dh")?, field("/keys/auth")?);
        let mut signature = self.inner.vapid.clone().add_sub_info(&info);
        signature.add_claim("sub", self.inner.config.vapid_subject.as_str());
        let signature = signature
            .build()
            .map_err(|e| SendError::Other(format!("VAPID signing failed: {e}")))?;
        let mut builder = WebPushMessageBuilder::new(&info);
        builder.set_payload(ContentEncoding::Aes128Gcm, payload);
        builder.set_ttl(WEB_PUSH_TTL_SECS);
        builder.set_vapid_signature(signature);
        let message = builder
            .build()
            .map_err(|e| SendError::Other(format!("Web Push encryption failed: {e}")))?;

        let (parts, body) = web_push::request_builder::build_request::<Vec<u8>>(message).into_parts();
        let mut req = self.inner.http.post(parts.uri.to_string()).body(body);
        for (name, value) in &parts.headers {
            req = req.header(name.as_str(), value.as_bytes());
        }
        let resp = req.send().await.map_err(|e| SendError::Other(e.to_string()))?;
        match resp.status().as_u16() {
            200..=299 => Ok(()),
            404 | 410 => Err(SendError::Gone),
            status => {
                let text = resp.text().await.unwrap_or_default();
                Err(SendError::Other(format!("Web Push HTTP {status}: {text}")))
            }
        }
    }

    async fn deliver(&self, endpoint: StoredPushEndpoint, notification: &Notification, web_payload: Option<&[u8]>) {
        let result = match (endpoint.platform, &endpoint.fcm_token, &endpoint.web_subscription, web_payload) {
            (PushPlatform::AndroidFcm, Some(token), _, _) => self.send_fcm(token, notification).await,
            (PushPlatform::WebPush, _, Some(sub), Some(payload)) => self.send_web_push(sub, payload).await,
            _ => return,
        };
        match result {
            Ok(()) => {}
            Err(SendError::Gone) => {
                if let Err(err) = self.inner.store.delete_push_endpoint(&endpoint.id).await {
                    tracing::error!(error = %err, "failed to delete stale push endpoint");
                }
            }
            Err(SendError::Other(msg)) => {
                tracing::error!(error = msg, platform = endpoint.platform.as_str(), "push delivery failed");
            }
        }
    }

    async fn dispatch(&self, user_id: &str, notification: Notification) {
        let endpoints = match self.inner.store.list_push_endpoints(user_id).await {
            Ok(list) => list,
            Err(err) => {
                tracing::error!(error = %err, user_id, "failed to load push endpoints");
                return;
            }
        };
        let web_payload = match &notification.web {
            Some(payload) => match serde_json::to_vec(payload) {
                Ok(bytes) => Some(bytes),
                Err(err) => {
                    tracing::error!(error = %err, "failed to encode Web Push payload");
                    None
                }
            },
            None => None,
        };
        futures_util::future::join_all(
            endpoints
                .into_iter()
                .map(|ep| self.deliver(ep, &notification, web_payload.as_deref())),
        )
        .await;
    }

    pub async fn notify_interaction_required(
        &self,
        user_id: &str,
        thread: &StoredThreadRecord,
        interaction: &InteractionDto,
    ) {
        let action_token = match self.inner.auth.sign_action_token(&interaction.id, user_id) {
            Ok(token) => token,
            Err(err) => {
                tracing::error!(error = %err, "failed to sign action token");
                return;
            }
        };
        let (title, text, options, allow_free_text, actions) = match &interaction.kind {
            InteractionKind::Approval { command, .. } => (
                format!("Orch · Approve command ({})", thread.workspace_label),
                command.clone(),
                Vec::new(),
                false,
                vec![
                    json!({ "action": "allow_once", "title": "Approve" }),
                    json!({ "action": "deny", "title": "Deny" }),
                ],
            ),
            InteractionKind::Question {
                question,
                options,
                allow_free_text,
                ..
            } => (
                format!("Orch · Question ({})", thread.workspace_label),
                question.clone(),
                options.clone(),
                *allow_free_text,
                options
                    .iter()
                    .take(2)
                    .enumerate()
                    .map(|(idx, opt)| {
                        json!({ "action": format!("option_{idx}"), "title": opt.chars().take(28).collect::<String>() })
                    })
                    .collect(),
            ),
        };
        let truncated = text.chars().count() > 240;
        let body: String = text.chars().take(240).collect();
        let fcm = fcm_data(vec![
            ("type", "interaction_required".to_string()),
            ("interactionId", interaction.id.clone()),
            ("threadId", thread.id.clone()),
            ("threadTitle", thread.title.clone()),
            ("workspaceLabel", thread.workspace_label.clone()),
            ("kind", interaction.kind.kind_str().to_string()),
            ("title", title.clone()),
            ("body", body.clone()),
            ("commandTruncated", truncated.to_string()),
            ("optionsJson", json!(options).to_string()),
            ("allowFreeText", allow_free_text.to_string()),
            ("actionToken", action_token.clone()),
        ]);
        let web = json!({
            "type": "interaction_required",
            "tag": format!("orch-int-{}", interaction.id),
            "title": title,
            "body": body,
            "icon": "/icon.png",
            "badge": "/badge.png",
            "interactionId": interaction.id,
            "threadId": thread.id,
            "kind": interaction.kind.kind_str(),
            "options": options,
            "actionToken": action_token,
            "actions": actions
        });
        self.dispatch(
            user_id,
            Notification {
                fcm,
                web: Some(web),
                high_priority: true,
            },
        )
        .await;
    }

    pub async fn notify_interaction_resolved(&self, user_id: &str, interaction: &InteractionDto) {
        let fcm = fcm_data(vec![
            ("type", "interaction_resolved".to_string()),
            ("interactionId", interaction.id.clone()),
            ("threadId", interaction.thread_id.clone()),
        ]);
        let web = json!({
            "type": "interaction_resolved",
            "tag": format!("orch-int-{}", interaction.id),
            "interactionId": interaction.id,
            "threadId": interaction.thread_id
        });
        self.dispatch(
            user_id,
            Notification {
                fcm,
                web: Some(web),
                high_priority: true,
            },
        )
        .await;
    }

    /// Task-progress updates for Android's ongoing notification, throttled per thread.
    pub async fn notify_run_progress(
        &self,
        user_id: &str,
        thread: &StoredThreadRecord,
        status: Option<&ThreadStatusDto>,
    ) {
        let now = Instant::now();
        if let Some(last) = self.inner.last_progress.get(&thread.id)
            && now.duration_since(*last) < PROGRESS_MIN_INTERVAL
            && status.is_some()
        {
            return;
        }
        self.inner.last_progress.insert(thread.id.clone(), now);
        let steps: Vec<Value> = status
            .map(|st| {
                st.steps
                    .iter()
                    .map(|s| json!({ "title": s.title, "status": s.status }))
                    .collect()
            })
            .unwrap_or_default();
        let fcm = fcm_data(vec![
            ("type", "run_progress".to_string()),
            ("threadId", thread.id.clone()),
            ("title", thread.title.clone()),
            ("workspaceLabel", thread.workspace_label.clone()),
            (
                "statusTitle",
                status.and_then(|s| s.title.clone()).unwrap_or_default(),
            ),
            ("stepsJson", Value::Array(steps).to_string()),
        ]);
        self.dispatch(
            user_id,
            Notification {
                fcm,
                web: None,
                high_priority: true,
            },
        )
        .await;
    }

    pub async fn notify_run_finished(&self, user_id: &str, thread: &StoredThreadRecord, run: &RunInfoDto) {
        self.inner.last_progress.remove(&thread.id);
        let (title, body) = match run.status {
            RunStatus::Completed => (
                format!("Orch · {}", thread.title),
                "Finished working on your request.".to_string(),
            ),
            RunStatus::Failed => (
                format!("Orch · Run failed ({})", thread.workspace_label),
                run.error_message
                    .clone()
                    .unwrap_or_else(|| "Agent run failed.".to_string()),
            ),
            RunStatus::Cancelled => (String::new(), String::new()),
            RunStatus::Running | RunStatus::WaitingInteraction => return,
        };
        let mut pairs = vec![
            ("type", "run_finished".to_string()),
            ("threadId", thread.id.clone()),
            ("runId", run.id.clone()),
            ("status", run.status.as_str().to_string()),
        ];
        let web = (run.status != RunStatus::Cancelled).then(|| {
            pairs.push(("title", title.clone()));
            pairs.push(("body", body.clone()));
            json!({
                "type": "run_finished",
                "tag": format!("orch-run-{}", thread.id),
                "title": title,
                "body": body,
                "icon": "/icon.png",
                "badge": "/badge.png",
                "threadId": thread.id
            })
        });
        self.dispatch(
            user_id,
            Notification {
                fcm: fcm_data(pairs),
                web,
                high_priority: false,
            },
        )
        .await;
    }
}
