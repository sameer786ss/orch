pub use orch_protocol::events::{
    ChatEvent, HistoryUserPart, SessionRecord, SessionRecordPage, SessionSummary, TurnUsage,
};
use rig::conversation::Conversation;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSnapshot {
    pub conversation: Conversation,
    #[serde(default)]
    pub context_tokens: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentRef {
    pub path: String,
    pub name: String,
    pub is_image: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_base64: Option<String>,
    #[serde(skip)]
    pub raw_bytes: Option<Vec<u8>>,
}
