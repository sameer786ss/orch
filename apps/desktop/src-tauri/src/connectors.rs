use std::sync::Arc;

use async_trait::async_trait;
use orch_client_core::error::ClientError;
use orch_client_core::http::OrchHttpClient;
use orchharness::connector_tools::client::{
    AccountWire, ComposioError, ComposioTransport, ConnectorCatalogEntry, ExecuteWire, SessionWire,
};
pub use orchharness::connectors::ConnectorManager;
use secrecy::ExposeSecret;
use serde_json::Value;

use crate::state::TokenHandle;

#[derive(Clone)]
pub struct CoreComposioTransport {
    core: OrchHttpClient,
    token: TokenHandle,
}

impl CoreComposioTransport {
    pub fn new(core: OrchHttpClient, token: TokenHandle) -> Self {
        Self { core, token }
    }

    fn bearer(&self) -> Result<String, ComposioError> {
        self.token
            .load_full()
            .map(|t| t.expose_secret().to_string())
            .filter(|t| !t.is_empty())
            .ok_or(ComposioError::NoToken)
    }

    fn map_err(err: ClientError) -> ComposioError {
        if let Some(status) = err.status {
            ComposioError::Rejected {
                status,
                code: err.code,
                message: err.message,
            }
        } else {
            ComposioError::Transport(err.message)
        }
    }
}

#[async_trait]
impl ComposioTransport for CoreComposioTransport {
    async fn catalog(&self) -> Result<Vec<ConnectorCatalogEntry>, ComposioError> {
        self.core
            .composio_catalog(&self.bearer()?)
            .await
            .map_err(Self::map_err)
    }

    async fn accounts(&self) -> Result<Vec<AccountWire>, ComposioError> {
        self.core
            .composio_accounts(&self.bearer()?)
            .await
            .map_err(Self::map_err)
    }

    async fn connect(&self, toolkit: &str) -> Result<String, ComposioError> {
        self.core
            .composio_connect(&self.bearer()?, toolkit, "desktop")
            .await
            .map_err(Self::map_err)
    }

    async fn disconnect(&self, account_id: &str) -> Result<(), ComposioError> {
        self.core
            .composio_disconnect(&self.bearer()?, account_id)
            .await
            .map_err(Self::map_err)
    }

    async fn create_session(&self, platform: Option<&str>) -> Result<SessionWire, ComposioError> {
        self.core
            .composio_session(&self.bearer()?, platform)
            .await
            .map_err(Self::map_err)
    }

    async fn execute_session_tool(
        &self,
        session_id: &str,
        tool_slug: &str,
        arguments: Value,
    ) -> Result<ExecuteWire, ComposioError> {
        self.core
            .composio_execute_session_tool(&self.bearer()?, session_id, tool_slug, arguments)
            .await
            .map_err(Self::map_err)
    }
}

pub fn new_connector_manager(core: OrchHttpClient, token: TokenHandle) -> ConnectorManager {
    ConnectorManager::new(Arc::new(CoreComposioTransport::new(core, token)))
}
