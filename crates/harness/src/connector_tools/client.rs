use async_trait::async_trait;
pub use orch_protocol::models::{
    ConnectorAccountDto as AccountWire, ConnectorCatalogEntry,
    ConnectorExecuteResponse as ExecuteWire, ConnectorToolDto as ToolWire,
};
use serde_json::Value;
use crate::error::AppError;

#[derive(Debug, thiserror::Error)]
pub enum ComposioError {
    #[error("You are signed out of Orch. Sign in again to use connectors.")]
    NoToken,
    #[error("{message}")]
    Rejected {
        status: u16,
        code: Option<String>,
        message: String,
    },
    #[error("The connector service could not be reached: {0}")]
    Transport(String),
    #[error("The connector service sent an unexpected response: {0}")]
    Malformed(String),
}

impl From<ComposioError> for AppError {
    fn from(error: ComposioError) -> Self {
        match error {
            ComposioError::NoToken => AppError::NoToken,
            other => AppError::Connector(other.to_string()),
        }
    }
}

#[async_trait]
pub trait ComposioTransport: Send + Sync {
    async fn catalog(&self) -> Result<Vec<ConnectorCatalogEntry>, ComposioError>;
    async fn accounts(&self) -> Result<Vec<AccountWire>, ComposioError>;
    async fn connect(&self, toolkit: &str) -> Result<String, ComposioError>;
    async fn disconnect(&self, account_id: &str) -> Result<(), ComposioError>;
    async fn toolkit_tools(&self, toolkit: &str) -> Result<Vec<ToolWire>, ComposioError>;
    async fn execute(&self, slug: &str, version: &str, arguments: Value) -> Result<ExecuteWire, ComposioError>;
}
