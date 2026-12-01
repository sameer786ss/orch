use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use moka::future::Cache;
use rig::tool::DynamicTool;

pub use crate::connector_tools::client::ConnectorCatalogEntry;
use crate::connector_tools::client::{AccountWire, ComposioTransport};
use crate::connector_tools::tool::ToolSpec;
use crate::error::{AppError, AppResult};

const ACTIVE_STATUS: &str = "ACTIVE";
const CATALOG_TTL: Duration = Duration::from_secs(300);
const ACCOUNTS_TTL: Duration = Duration::from_secs(30);

pub type ConnectorCatalogCache = Cache<(), Arc<Vec<ConnectorCatalogEntry>>>;
pub type ConnectorAccountsCache = Cache<String, Arc<Vec<AccountWire>>>;

pub fn new_catalog_cache() -> ConnectorCatalogCache {
    Cache::builder().time_to_live(CATALOG_TTL).build()
}

pub fn new_accounts_cache() -> ConnectorAccountsCache {
    Cache::builder()
        .max_capacity(4_096)
        .time_to_live(ACCOUNTS_TTL)
        .build()
}

pub struct ConnectorManager {
    client: Arc<dyn ComposioTransport>,
    account_cache_key: String,
    accounts_cache: ConnectorAccountsCache,
    catalog_cache: ConnectorCatalogCache,
}

impl ConnectorManager {
    pub fn new(client: Arc<dyn ComposioTransport>) -> Self {
        Self::new_with_shared_caches(
            client,
            "default".to_string(),
            new_catalog_cache(),
            new_accounts_cache(),
        )
    }

    pub fn new_with_shared_caches(
        client: Arc<dyn ComposioTransport>,
        account_cache_key: String,
        catalog_cache: ConnectorCatalogCache,
        accounts_cache: ConnectorAccountsCache,
    ) -> Self {
        Self {
            client,
            account_cache_key,
            accounts_cache,
            catalog_cache,
        }
    }

    pub fn clear_cache(&self) {
        self.accounts_cache.invalidate_all();
        self.catalog_cache.invalidate_all();
    }

    pub async fn invalidate_user_accounts(&self) {
        self.accounts_cache.invalidate(&self.account_cache_key).await;
    }

    pub async fn catalog(&self) -> AppResult<Vec<ConnectorCatalogEntry>> {
        let client = self.client.clone();
        let cached = self
            .catalog_cache
            .try_get_with((), async move {
                client.catalog().await.map(Arc::new).map_err(AppError::from)
            })
            .await
            .map_err(|e| AppError::Connector(e.to_string()))?;
        Ok((*cached).clone())
    }

    async fn get_accounts(&self) -> AppResult<Arc<Vec<AccountWire>>> {
        let client = self.client.clone();
        self.accounts_cache
            .try_get_with(self.account_cache_key.clone(), async move {
                client.accounts().await.map(Arc::new).map_err(AppError::from)
            })
            .await
            .map_err(|e| AppError::Connector(e.to_string()))
    }

    pub async fn connected_ids(&self) -> AppResult<Vec<String>> {
        let accounts = self.get_accounts().await?;
        let mut seen = HashSet::new();
        Ok(accounts
            .iter()
            .filter(|account| account.status == ACTIVE_STATUS)
            .map(|account| account.toolkit.to_ascii_lowercase())
            .filter(|id| seen.insert(id.clone()))
            .collect())
    }

    pub async fn begin_connect(&self, id: &str) -> AppResult<String> {
        let toolkit = id.trim().to_ascii_lowercase();
        self.invalidate_user_accounts().await;
        Ok(self.client.connect(&toolkit).await?)
    }

    pub async fn disconnect(&self, id: &str) -> AppResult<()> {
        let toolkit = id.trim().to_ascii_lowercase();
        let accounts = self.client.accounts().await?;
        let account = accounts
            .iter()
            .find(|account| {
                account.toolkit.eq_ignore_ascii_case(&toolkit) && account.status == ACTIVE_STATUS
            })
            .ok_or_else(|| AppError::ConnectorNotConnected(toolkit.clone()))?;
        self.invalidate_user_accounts().await;
        Ok(self.client.disconnect(&account.id).await?)
    }

    pub async fn prepare_session(&self, platform: Option<&str>) -> AppResult<Vec<DynamicTool>> {
        let mut session = self.client.create_session(platform).await?;
        session.tools.sort_by(|a, b| a.slug.cmp(&b.slug));
        let session_id: Arc<str> = session.session_id.into();
        let mut tools = Vec::with_capacity(session.tools.len());
        for wire in session.tools {
            let slug = wire.slug.clone();
            let spec = ToolSpec::from_wire(wire)
                .map_err(|reason| AppError::Connector(format!("{slug}: {reason}")))?;
            tools.push(spec.to_tool(self.client.clone(), session_id.clone())?);
        }
        Ok(tools)
    }
}
