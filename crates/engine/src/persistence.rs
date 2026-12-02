pub use orch_protocol::events::{
    BlobRef, ChatEvent, HistoryUserPart, SessionRecord, SessionRecordPage, SessionSummary,
    TurnUsage,
};
use rig::completion::Message;
pub use rig::conversation::Conversation;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSnapshot {
    pub conversation: Conversation,
    #[serde(default)]
    pub context_tokens: u64,
    #[serde(default)]
    pub rev: u64,
}

#[derive(Debug, Clone, Default)]
pub struct StepCommit {
    pub idempotency_key: Option<String>,
    pub events: Vec<ChatEvent>,
    pub usage: Option<TurnUsage>,
    pub context_tokens: Option<u64>,
    pub appended_messages: Vec<Message>,
    pub snapshot: Option<SessionSnapshot>,
    pub release_run_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CompactionCommit {
    pub expected_rev: u64,
    pub snapshot: SessionSnapshot,
    pub events: Vec<ChatEvent>,
    pub context_tokens: u64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CommitAck {
    pub rev: u64,
    pub last_seq: i64,
    pub first_seq: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentRef {
    pub path: String,
    pub name: String,
    pub is_image: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blob_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip)]
    pub raw_bytes: Option<Vec<u8>>,
}
