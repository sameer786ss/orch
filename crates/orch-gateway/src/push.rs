use std::collections::HashMap;
use std::sync::Arc;

use orch_protocol::{
    InteractionDto, OrchError, OrchResult, PushPlatform, PushRegisterRequestDto, RunInfoDto,
    RunStatus, ThreadStatusDto,
};
use orch_storage::{PgStorage, StoredThreadRecord, UpsertPushEndpointInput};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use web_push::{
    ContentEncoding, IsahcWebPushClient, SubscriptionInfo, VapidSignatureBuilder, WebPushClient,
    WebPushMessageBuilder,
};

use crate::auth::CloudAuthService;

#[derive(Debug, Clone)]
pub struct PushServiceConfig {
    pub project_id: String,
    pub vapid_public_key: String,
    pub vapid_private_key: String,
    pub vapid_subject: String,
}

pub type PushErrorCallback = Arc<dyn Fn(&str, &str) + Send + Sync>;

#[derive(Clone)]
pub struct CloudPushService {
    config: PushServiceConfig,
    storage: PgStorage,
    auth: CloudAuthService,
    http: reqwest::Client,
    web_client: Arc<IsahcWebPushClient>,
    on_error: Option<PushErrorCallback>,
}

impl std::fmt::Debug for CloudPushService {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CloudPushService")
            .field("project_id", &self.config.project_id)
            .finish_non_exhaustive()
    }
}

impl CloudPushService {
    pub fn new(
        config: PushServiceConfig,
        storage: PgStorage,
        auth: CloudAuthService,
        on_error: Option<PushErrorCallback>,
    ) -> OrchResult<Self> {
        let http = reqwest::Client::builder()
            .pool_max_idle_per_host(16)
            .build()
            .map_err(|e| OrchError::internal(format!("Failed to build push HTTP client: {e}")))?;
        let web_client = IsahcWebPushClient::new()
            .map_err(|e| OrchError::internal(format!("Failed to build WebPush client: {e}")))?;

        Ok(Self {
            config,
            storage,
            auth,
            http,
            web_client: Arc::new(web_client),
            on_error,
        })
    }

    #[must_use]
    pub fn vapid_public_key(&self) -> &str {
        &self.config.vapid_public_key
    }

    fn report_err(&self, msg: &str, ctx: &str) {
        if let Some(cb) = &self.on_error {
            cb(msg, ctx);
        }
    }

    pub async fn register(&self, user_id: &str, body: PushRegisterRequestDto) -> OrchResult<()> {
        let key_source = match body.platform {
            PushPlatform::AndroidFcm => {
                let tok = body
                    .fcm_token
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        OrchError::bad_request("fcmToken is required for android_fcm")
                    })?;
                format!("fcm:{tok}")
            }
            PushPlatform::WebPush => {
                let sub = body.web_subscription.as_ref().ok_or_else(|| {
                    OrchError::bad_request("webSubscription is required for web_push")
                })?;
                if sub.endpoint.trim().is_empty() {
                    return Err(OrchError::bad_request(
                        "webSubscription is required for web_push",
                    ));
                }
                format!("web:{}", sub.endpoint)
            }
        };

        let digest = Sha256::digest(format!("{user_id}:{key_source}").as_bytes());
        let id: String = digest
            .iter()
            .take(16)
            .map(|b| format!("{b:02x}"))
            .collect();

        let web_sub_val = body
            .web_subscription
            .as_ref()
            .and_then(|s| serde_json::to_value(s).ok());

        self.storage
            .upsert_push_endpoint(UpsertPushEndpointInput {
                id,
                user_id: user_id.to_string(),
                platform: body.platform,
                fcm_token: body.fcm_token,
                web_subscription_json: web_sub_val,
                device_label: body.device_label,
            })
            .await
    }

    async fn send_fcm(&self, token: &str, data: HashMap<String, String>, high_priority: bool) -> Result<(), FcmSendError> {
        let access_token = self
            .auth
            .get_google_access_token("https://www.googleapis.com/auth/firebase.messaging")
            .await
            .map_err(|e| FcmSendError::Other(e.to_string()))?;

        let url = format!(
            "https://fcm.googleapis.com/v1/projects/{}/messages:send",
            self.config.project_id
        );
        let mut msg = json!({
            "token": token,
            "data": data
        });
        if high_priority && let Some(obj) = msg.as_object_mut() {
            obj.insert("android".to_string(), json!({ "priority": "HIGH" }));
        }

        let resp = self
            .http
            .post(&url)
            .bearer_auth(&access_token)
            .json(&json!({ "message": msg }))
            .send()
            .await
            .map_err(|e| FcmSendError::Other(e.to_string()))?;

        if resp.status().is_success() {
            return Ok(());
        }
        let status = resp.status().as_u16();
        let text = resp.text().await.unwrap_or_default();
        if status == 404 || text.contains("UNREGISTERED") || text.contains("registration-token-not-registered") {
            return Err(FcmSendError::Unregistered);
        }
        Err(FcmSendError::Other(format!("FCM HTTP {status}: {text}")))
    }

    async fn send_web_push(&self, sub_json: &Value, payload_bytes: &[u8]) -> Result<(), WebPushSendError> {
        let endpoint = sub_json
            .get("endpoint")
            .and_then(Value::as_str)
            .ok_or_else(|| WebPushSendError::Other("Missing subscription endpoint".to_string()))?;
        let p256dh = sub_json
            .pointer("/keys/p256dh")
            .and_then(Value::as_str)
            .ok_or_else(|| WebPushSendError::Other("Missing p256dh key".to_string()))?;
        let auth = sub_json
            .pointer("/keys/auth")
            .and_then(Value::as_str)
            .ok_or_else(|| WebPushSendError::Other("Missing auth key".to_string()))?;

        let sub_info = SubscriptionInfo::new(endpoint, p256dh, auth);
        let mut builder = WebPushMessageBuilder::new(&sub_info);
        builder.set_payload(ContentEncoding::Aes128Gcm, payload_bytes);
        let mut sig_builder = VapidSignatureBuilder::from_base64(
            &self.config.vapid_private_key,
            &sub_info,
        )
        .map_err(|e| WebPushSendError::Other(e.to_string()))?;
        sig_builder.add_claim("sub", self.config.vapid_subject.as_str());
        let sig = sig_builder
            .build()
            .map_err(|e| WebPushSendError::Other(e.to_string()))?;
        builder.set_vapid_signature(sig);

        let message = builder
            .build()
            .map_err(|e| WebPushSendError::Other(e.to_string()))?;

        match self.web_client.send(message).await {
            Ok(()) => Ok(()),
            Err(
                web_push::WebPushError::EndpointNotValid(_)
                | web_push::WebPushError::EndpointNotFound(_),
            ) => Err(WebPushSendError::Gone),
            Err(e) => Err(WebPushSendError::Other(e.to_string())),
        }
    }

    async fn dispatch_to_endpoints(
        &self,
        user_id: &str,
        fcm_data: HashMap<String, String>,
        high_priority: bool,
        web_payload: Option<Value>,
    ) {
        let Ok(endpoints) = self.storage.list_push_endpoints(user_id).await else {
            return;
        };
        if endpoints.is_empty() {
            return;
        }
        let web_bytes = web_payload.and_then(|v| serde_json::to_vec(&v).ok());

        for ep in endpoints {
            match ep.platform {
                PushPlatform::AndroidFcm => {
                    if let Some(ref token) = ep.fcm_token {
                        match self.send_fcm(token, fcm_data.clone(), high_priority).await {
                            Ok(()) => {}
                            Err(FcmSendError::Unregistered) => {
                                let _ = self.storage.delete_push_endpoint(&ep.id).await;
                            }
                            Err(FcmSendError::Other(msg)) => {
                                self.report_err(&msg, "push:fcm_send");
                            }
                        }
                    }
                }
                PushPlatform::WebPush => {
                    if let (Some(sub), Some(bytes)) = (&ep.web_subscription_json, &web_bytes) {
                        match self.send_web_push(sub, bytes).await {
                            Ok(()) => {}
                            Err(WebPushSendError::Gone) => {
                                let _ = self.storage.delete_push_endpoint(&ep.id).await;
                            }
                            Err(WebPushSendError::Other(msg)) => {
                                self.report_err(&msg, "push:web_send");
                            }
                        }
                    }
                }
            }
        }
    }

    pub async fn notify_interaction_required(
        &self,
        user_id: &str,
        thread: &StoredThreadRecord,
        interaction: &InteractionDto,
    ) {
        let action_token = self
            .auth
            .sign_interaction_action_token(interaction.id(), user_id);
        let (title, raw_body, options, allow_free_text) = match interaction {
            InteractionDto::Approval { command, .. } => (
                format!("Orch · Approve command ({})", thread.workspace_label),
                command.as_str(),
                Vec::new(),
                false,
            ),
            InteractionDto::Question {
                question,
                options,
                allow_free_text,
                ..
            } => (
                format!("Orch · Question ({})", thread.workspace_label),
                question.as_str(),
                options.clone(),
                *allow_free_text,
            ),
        };
        let body_trunc: String = raw_body.chars().take(240).collect();

        let mut fcm_data = HashMap::new();
        fcm_data.insert("type".to_string(), "interaction_required".to_string());
        fcm_data.insert("interactionId".to_string(), interaction.id().to_string());
        fcm_data.insert("threadId".to_string(), thread.id.clone());
        fcm_data.insert("threadTitle".to_string(), thread.title.clone());
        fcm_data.insert("workspaceLabel".to_string(), thread.workspace_label.clone());
        fcm_data.insert("kind".to_string(), interaction.kind_str().to_string());
        fcm_data.insert("title".to_string(), title.clone());
        fcm_data.insert("body".to_string(), body_trunc.clone());
        fcm_data.insert(
            "commandTruncated".to_string(),
            (raw_body.chars().count() > 240).to_string(),
        );
        fcm_data.insert(
            "optionsJson".to_string(),
            serde_json::to_string(&options).unwrap_or_else(|_| "[]".to_string()),
        );
        fcm_data.insert("allowFreeText".to_string(), allow_free_text.to_string());
        fcm_data.insert("actionToken".to_string(), action_token.clone());

        let actions: Vec<Value> = if matches!(interaction, InteractionDto::Approval { .. }) {
            vec![
                json!({ "action": "allow_once", "title": "Approve" }),
                json!({ "action": "deny", "title": "Deny" }),
            ]
        } else {
            options
                .iter()
                .take(2)
                .enumerate()
                .map(|(idx, opt)| {
                    let t: String = opt.chars().take(28).collect();
                    json!({ "action": format!("option_{idx}"), "title": t })
                })
                .collect()
        };

        let web_payload = json!({
            "type": "interaction_required",
            "tag": format!("orch-int-{}", interaction.id()),
            "title": title,
            "body": body_trunc,
            "icon": "/icon.png",
            "badge": "/badge.png",
            "interactionId": interaction.id(),
            "threadId": thread.id,
            "kind": interaction.kind_str(),
            "options": options,
            "actionToken": action_token,
            "actions": actions
        });

        self.dispatch_to_endpoints(user_id, fcm_data, true, Some(web_payload))
            .await;
    }

    pub async fn notify_interaction_resolved(&self, user_id: &str, interaction: &InteractionDto) {
        let mut fcm_data = HashMap::new();
        fcm_data.insert("type".to_string(), "interaction_resolved".to_string());
        fcm_data.insert("interactionId".to_string(), interaction.id().to_string());
        fcm_data.insert("threadId".to_string(), interaction.thread_id().to_string());

        let web_payload = json!({
            "type": "interaction_resolved",
            "tag": format!("orch-int-{}", interaction.id()),
            "interactionId": interaction.id(),
            "threadId": interaction.thread_id()
        });

        self.dispatch_to_endpoints(user_id, fcm_data, true, Some(web_payload))
            .await;
    }

    pub async fn notify_run_progress(
        &self,
        user_id: &str,
        thread: &StoredThreadRecord,
        status: Option<&ThreadStatusDto>,
    ) {
        let steps_json = status
            .map(|st| {
                let compact: Vec<Value> = st
                    .steps
                    .iter()
                    .map(|s| json!({ "title": s.title, "status": s.status }))
                    .collect();
                serde_json::to_string(&compact).unwrap_or_else(|_| "[]".to_string())
            })
            .unwrap_or_else(|| "[]".to_string());

        let mut fcm_data = HashMap::new();
        fcm_data.insert("type".to_string(), "run_progress".to_string());
        fcm_data.insert("threadId".to_string(), thread.id.clone());
        fcm_data.insert("title".to_string(), thread.title.clone());
        fcm_data.insert("workspaceLabel".to_string(), thread.workspace_label.clone());
        fcm_data.insert(
            "statusTitle".to_string(),
            status
                .and_then(|s| s.title.as_deref())
                .unwrap_or("")
                .to_string(),
        );
        fcm_data.insert("stepsJson".to_string(), steps_json);

        self.dispatch_to_endpoints(user_id, fcm_data, true, None)
            .await;
    }

    pub async fn notify_run_finished(
        &self,
        user_id: &str,
        thread: &StoredThreadRecord,
        run: &RunInfoDto,
    ) {
        if run.status == RunStatus::Cancelled {
            let mut fcm_data = HashMap::new();
            fcm_data.insert("type".to_string(), "run_finished".to_string());
            fcm_data.insert("threadId".to_string(), thread.id.clone());
            fcm_data.insert("runId".to_string(), run.id.clone());
            fcm_data.insert("status".to_string(), run.status.as_str().to_string());
            self.dispatch_to_endpoints(user_id, fcm_data, false, None)
                .await;
            return;
        }
        if !matches!(run.status, RunStatus::Completed | RunStatus::Failed) {
            return;
        }

        let title = if run.status == RunStatus::Failed {
            format!("Orch · Run failed ({})", thread.workspace_label)
        } else {
            format!("Orch · {}", thread.title)
        };
        let body = if run.status == RunStatus::Failed {
            run.error_message
                .clone()
                .unwrap_or_else(|| "Agent run failed.".to_string())
        } else {
            "Finished working on your request.".to_string()
        };

        let mut fcm_data = HashMap::new();
        fcm_data.insert("type".to_string(), "run_finished".to_string());
        fcm_data.insert("threadId".to_string(), thread.id.clone());
        fcm_data.insert("runId".to_string(), run.id.clone());
        fcm_data.insert("status".to_string(), run.status.as_str().to_string());
        fcm_data.insert("title".to_string(), title.clone());
        fcm_data.insert("body".to_string(), body.clone());

        let web_payload = json!({
            "type": "run_finished",
            "tag": format!("orch-run-{}", thread.id),
            "title": title,
            "body": body,
            "icon": "/icon.png",
            "badge": "/badge.png",
            "threadId": thread.id
        });

        self.dispatch_to_endpoints(user_id, fcm_data, false, Some(web_payload))
            .await;
    }
}

enum FcmSendError {
    Unregistered,
    Other(String),
}

enum WebPushSendError {
    Gone,
    Other(String),
}
