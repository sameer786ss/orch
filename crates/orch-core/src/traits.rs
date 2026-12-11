use async_trait::async_trait;
use bytes::Bytes;
use crate::wire::views::ChatMessageView;
use rig::conversation::Conversation;
use rig::operation::Completion;
use rig::DynModel;

use crate::error::AppResult;
use crate::llm::client::ChatClient;
use crate::tools::{ConnectorArgs, WebSearchArgs};
use crate::wire::events::{BlobRef, SessionRecordPage, TurnUsage};

#[async_trait]
pub trait BlobWriter: Send + Sync {
    async fn store_blob(
        &self,
        name: Option<&str>,
        mime_type: Option<&str>,
        bytes: Bytes,
    ) -> AppResult<BlobRef>;
}

#[async_trait]
pub trait RemoteShell: Send + Sync {
    async fn run(&self, command: &str, cwd: Option<&str>, timeout_secs: Option<u64>) -> AppResult<(i32, String)>;
}

#[async_trait]
pub trait SessionStore: Send + Sync {
    async fn load_conversation(&self, session_id: &str) -> AppResult<Conversation>;
    async fn save_conversation(&self, session_id: &str, conv: &mut Conversation) -> AppResult<i64>;
    async fn get_history(
        &self,
        session_id: &str,
        limit: usize,
        before_seq: Option<i64>,
    ) -> AppResult<SessionRecordPage>;
    async fn get_messages_after(
        &self,
        session_id: &str,
        after_seq: i64,
    ) -> AppResult<(i64, Vec<ChatMessageView>)> {
        let conv = self.load_conversation(session_id).await?;
        Ok(crate::projection::project_after(&conv, after_seq))
    }
    async fn record_usage(&self, _session_id: &str, _usage: TurnUsage) -> AppResult<()> {
        Ok(())
    }
    async fn check_idempotency(&self, _session_id: &str, _key: &str) -> AppResult<Option<(String, i64)>> {
        Ok(None)
    }
    async fn record_idempotency(&self, _session_id: &str, _key: &str, _run_id: &str, _seq: i64) -> AppResult<()> {
        Ok(())
    }
    async fn set_session_title(&self, _session_id: &str, _title: &str) -> AppResult<()> {
        Ok(())
    }
}

#[async_trait]
pub trait LlmProvider: Send + Sync {
    fn chat_client(&self) -> AppResult<ChatClient>;
    fn summary_model(&self) -> AppResult<DynModel<Completion>>;
    async fn web_search(&self, args: WebSearchArgs) -> AppResult<serde_json::Value>;
    async fn connector(&self, args: ConnectorArgs, platform: Option<&str>) -> AppResult<serde_json::Value>;
}
