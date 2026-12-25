use orch_protocol::{
    AUDIO_EXTENSIONS, ApprovalDecision, AttachmentInputDto, BINARY_EXTENSIONS, CLOUD_DEFAULT_WORKSPACE,
    CLOUD_WORKSPACE_PREFIX, CLOUD_WORKSPACE_ROOT, CODE_MIME_TYPES, COMPACTION_THRESHOLD_PCT,
    ClientLimitsDto, DEFAULT_APP_URL, DEFAULT_CLOUD_API_URL, DEFAULT_MODEL_ID,
    DEFAULT_THINKING_LEVEL, DEFAULT_THREAD_TITLE, DEFAULT_WEB_APP_URL, DEFAULT_WORKSPACE_LABEL,
    IMAGE_VIEWER_EXTENSIONS, LOCAL_DEFAULT_WORKSPACE, MARKDOWN_EXTENSIONS, ModelOptionDto,
    ORCH_VERSION, PDF_EXTENSIONS, TERMINAL_MAX_COLS, TERMINAL_MAX_ROWS, TERMINAL_MIN_COLS,
    TERMINAL_MIN_ROWS, TerminalServerFrameDto, ThinkingLevel, TimelineBlockDto, VIDEO_EXTENSIONS,
    WorkedItemDto, client_limits_dto, to_model_option_dtos,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, thiserror::Error, Serialize, Deserialize)]
#[cfg_attr(not(target_arch = "wasm32"), derive(uniffi::Error))]
pub enum ClientError {
    #[error("{detail}")]
    Api {
        status: i32,
        code: Option<String>,
        detail: String,
    },
    #[error("{detail}")]
    Network { detail: String },
    #[error("{detail}")]
    Unauthorized { detail: String },
    #[error("{detail}")]
    InvalidInput { detail: String },
    #[error("{detail}")]
    Serialization { detail: String },
    #[error("Cancelled")]
    Cancelled,
}

impl ClientError {
    #[must_use]
    pub fn api(status: u16, code: Option<String>, message: impl Into<String>) -> Self {
        Self::Api {
            status: i32::from(status),
            code,
            detail: message.into(),
        }
    }

    #[must_use]
    pub fn network(message: impl Into<String>) -> Self {
        Self::Network {
            detail: message.into(),
        }
    }

    #[must_use]
    pub fn unauthorized(message: impl Into<String>) -> Self {
        Self::Unauthorized {
            detail: message.into(),
        }
    }

    #[must_use]
    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::InvalidInput {
            detail: message.into(),
        }
    }

    #[must_use]
    pub fn serialization(message: impl Into<String>) -> Self {
        Self::Serialization {
            detail: message.into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_arch = "wasm32"), derive(uniffi::Record))]
pub struct ClientApprovalOption {
    pub decision: ApprovalDecision,
    pub label: String,
    pub icon: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_arch = "wasm32"), derive(uniffi::Record))]
pub struct ClientAttachmentCandidate {
    pub id: String,
    pub name: String,
    pub path: String,
    pub mime: String,
    pub size_bytes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_arch = "wasm32"), derive(uniffi::Record))]
pub struct ClientAttachmentValidation {
    pub accepted_ids: Vec<String>,
    pub rejected_ids: Vec<String>,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_arch = "wasm32"), derive(uniffi::Record))]
pub struct ClientFirebaseTokens {
    pub id_token: String,
    pub refresh_token: String,
    pub expires_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_arch = "wasm32"), derive(uniffi::Record))]
pub struct ClientPkcePair {
    pub verifier: String,
    pub challenge: String,
    pub state: String,
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn is_write_tool_name(name: &str) -> bool {
    matches!(
        name,
        "write_file" | "replace_file_content" | "multi_replace_file_content"
    )
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
#[cfg_attr(not(target_arch = "wasm32"), derive(uniffi::Enum))]
pub enum ClientTerminalServerFrame {
    Output { data: Vec<u8> },
    Exited { code: i32 },
    Error { message: String },
}

impl From<TerminalServerFrameDto> for ClientTerminalServerFrame {
    fn from(v: TerminalServerFrameDto) -> Self {
        match v {
            TerminalServerFrameDto::Exit { code } => Self::Exited { code },
            TerminalServerFrameDto::Error { message } => Self::Error { message },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
#[cfg_attr(not(target_arch = "wasm32"), derive(uniffi::Enum))]
pub enum ClientTimelineRow {
    User {
        key: String,
        block_id: String,
        run_id: String,
        text: String,
        attachments: Vec<AttachmentInputDto>,
        created_at: i64,
    },
    Assistant {
        key: String,
        block_id: String,
        run_id: String,
        text: String,
        streaming: bool,
        is_last_in_turn: bool,
    },
    Work {
        key: String,
        run_id: String,
        items: Vec<WorkedItemDto>,
        started_at: i64,
        finished_at: Option<i64>,
        duration_ms: Option<i64>,
        live: bool,
        has_failure: bool,
    },
    Compaction {
        key: String,
        block: TimelineBlockDto,
    },
    ChangedFiles {
        key: String,
        run_id: String,
        files: Vec<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_arch = "wasm32"), derive(uniffi::Record))]
pub struct ClientConstants {
    pub orch_version: String,
    pub compaction_threshold_pct: i64,
    pub attachment_limits: ClientLimitsDto,
    pub terminal_min_cols: i32,
    pub terminal_max_cols: i32,
    pub terminal_min_rows: i32,
    pub terminal_max_rows: i32,
    pub cloud_workspace_root: String,
    pub cloud_default_workspace: String,
    pub local_default_workspace: String,
    pub cloud_workspace_prefix: String,
    pub default_workspace_label: String,
    pub default_thread_title: String,
    pub default_cloud_api_url: String,
    pub default_web_app_url: String,
    pub default_app_url: String,
    pub default_model_id: String,
    pub default_thinking_level: ThinkingLevel,
    pub image_viewer_extensions: Vec<String>,
    pub video_extensions: Vec<String>,
    pub audio_extensions: Vec<String>,
    pub markdown_extensions: Vec<String>,
    pub pdf_extensions: Vec<String>,
    pub binary_extensions: Vec<String>,
    pub text_extensions: Vec<String>,
    pub model_catalog: Vec<ModelOptionDto>,
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn get_client_constants() -> ClientConstants {
    ClientConstants {
        orch_version: ORCH_VERSION.to_string(),
        compaction_threshold_pct: COMPACTION_THRESHOLD_PCT,
        attachment_limits: client_limits_dto(),
        terminal_min_cols: i32::from(TERMINAL_MIN_COLS),
        terminal_max_cols: i32::from(TERMINAL_MAX_COLS),
        terminal_min_rows: i32::from(TERMINAL_MIN_ROWS),
        terminal_max_rows: i32::from(TERMINAL_MAX_ROWS),
        cloud_workspace_root: CLOUD_WORKSPACE_ROOT.to_string(),
        cloud_default_workspace: CLOUD_DEFAULT_WORKSPACE.to_string(),
        local_default_workspace: LOCAL_DEFAULT_WORKSPACE.to_string(),
        cloud_workspace_prefix: CLOUD_WORKSPACE_PREFIX.to_string(),
        default_workspace_label: DEFAULT_WORKSPACE_LABEL.to_string(),
        default_thread_title: DEFAULT_THREAD_TITLE.to_string(),
        default_cloud_api_url: DEFAULT_CLOUD_API_URL.to_string(),
        default_web_app_url: DEFAULT_WEB_APP_URL.to_string(),
        default_app_url: DEFAULT_APP_URL.to_string(),
        default_model_id: DEFAULT_MODEL_ID.to_string(),
        default_thinking_level: DEFAULT_THINKING_LEVEL,
        image_viewer_extensions: IMAGE_VIEWER_EXTENSIONS
            .iter()
            .map(|s| (*s).to_string())
            .collect(),
        video_extensions: VIDEO_EXTENSIONS.iter().map(|s| (*s).to_string()).collect(),
        audio_extensions: AUDIO_EXTENSIONS.iter().map(|s| (*s).to_string()).collect(),
        markdown_extensions: MARKDOWN_EXTENSIONS.iter().map(|s| (*s).to_string()).collect(),
        pdf_extensions: PDF_EXTENSIONS.iter().map(|s| (*s).to_string()).collect(),
        binary_extensions: BINARY_EXTENSIONS.iter().map(|s| (*s).to_string()).collect(),
        text_extensions: CODE_MIME_TYPES.iter().map(|(ext, _)| (*ext).to_string()).collect(),
        model_catalog: to_model_option_dtos(),
    }
}
