use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use dashmap::DashMap;
use moka::future::Cache;
use crate::gateway::composio::{
    new_accounts_cache, new_catalog_cache, new_mcp_session_cache, ComposioMcpSessionCache,
    ConnectorAccountsCache, ConnectorCatalogCache,
};
use orch_core::turn::TurnSupervisor;
use crate::runtime::{CloudBlobStore, Database, R2Storage, SandboxManager};
use orch_core::server::UserEventHub;
use reqwest_middleware::{ClientBuilder, ClientWithMiddleware};
use reqwest_retry::{policies::ExponentialBackoff, RetryTransientMiddleware};
use tokio_util::sync::CancellationToken;

use crate::gateway::auth_handoff::PendingAuthHandoff;
use crate::gateway::openai::VertexTokenProvider;
use crate::gateway::utility::UtilityKeyPool;
use crate::shared::auth::{new_firebase_config, FirebaseConfig};
use crate::shared::budget::BudgetStatus;
use crate::shared::config::{self, Config};

const USER_AGENT: &str = concat!("OrchCloud/", env!("CARGO_PKG_VERSION"));

#[derive(Clone)]
pub struct ServerState {
    pub config: Arc<Config>,
    pub http: reqwest::Client,
    pub retrying_http: ClientWithMiddleware,
    pub streaming_http: reqwest::Client,
    pub db: Database,
    pub storage: R2Storage,
    pub blobs: CloudBlobStore,
    pub firebase: FirebaseConfig,
    pub verified_users_cache: Cache<String, String>,
    pub auth_handoffs: Cache<String, PendingAuthHandoff>,
    pub budget_cache: Cache<String, BudgetStatus>,
    pub budget_epoch: Arc<DashMap<String, u64>>,
    pub connector_catalog_cache: ConnectorCatalogCache,
    pub connector_accounts_cache: ConnectorAccountsCache,
    pub composio_mcp_sessions: ComposioMcpSessionCache,
    pub vertex_tokens: VertexTokenProvider,
    pub utility_keys: UtilityKeyPool,
    pub sandbox_manager: SandboxManager,
    pub supervisor: TurnSupervisor,
    pub transcribe_tickets: Cache<String, String>,
    pub user_events: UserEventHub,
    pub draining: Arc<AtomicBool>,
    pub shutdown: CancellationToken,
}

impl ServerState {
    pub async fn new(config: Config) -> Self {
        let http = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .connect_timeout(Duration::from_secs(config::HTTP_CONNECT_TIMEOUT_SECS))
            .timeout(Duration::from_secs(config::HTTP_REQUEST_TIMEOUT_SECS))
            .pool_idle_timeout(Duration::from_secs(30))
            .tcp_keepalive(Duration::from_secs(30))
            .build()
            .expect("failed to build http client");
        let streaming_http = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .connect_timeout(Duration::from_secs(config::HTTP_CONNECT_TIMEOUT_SECS))
            .pool_idle_timeout(Duration::from_secs(30))
            .tcp_keepalive(Duration::from_secs(15))
            .tcp_nodelay(true)
            .build()
            .expect("failed to build streaming http client");
        let retry_policy = ExponentialBackoff::builder().build_with_max_retries(2);
        let retrying_http = ClientBuilder::new(http.clone())
            .with(RetryTransientMiddleware::new_with_policy(retry_policy))
            .build();
        let db = Database::connect(&config.database_url).await;
        let storage = R2Storage::new(&config.r2);
        let blobs = CloudBlobStore::new(db.clone(), storage.clone());
        let shutdown = CancellationToken::new();

        let firebase = new_firebase_config(&config.project_id);
        let vertex_tokens = VertexTokenProvider::new(http.clone());
        let utility_keys = UtilityKeyPool::new(&config.utility);
        let connector_catalog_cache = new_catalog_cache();
        let connector_accounts_cache = new_accounts_cache();
        let composio_mcp_sessions = new_mcp_session_cache();
        let sandbox_manager = SandboxManager::new(
            config.e2b.clone(),
            http.clone(),
            streaming_http.clone(),
            db.clone(),
        );
        let supervisor = TurnSupervisor::new(shutdown.clone());

        Self {
            config: Arc::new(config),
            http,
            retrying_http,
            streaming_http,
            db,
            storage,
            blobs,
            firebase,
            verified_users_cache: Cache::builder()
                .time_to_live(Duration::from_secs(config::VERIFIED_USER_CACHE_TTL_SECS))
                .max_capacity(config::VERIFIED_USER_CACHE_CAPACITY)
                .build(),
            auth_handoffs: Cache::builder()
                .time_to_live(Duration::from_secs(120))
                .max_capacity(2048)
                .build(),
            budget_cache: Cache::builder()
                .time_to_live(Duration::from_secs(config::BUDGET_CACHE_TTL_SECS))
                .max_capacity(config::BUDGET_CACHE_CAPACITY)
                .build(),
            budget_epoch: Arc::new(DashMap::new()),
            connector_catalog_cache,
            connector_accounts_cache,
            composio_mcp_sessions,
            vertex_tokens,
            utility_keys,
            sandbox_manager,
            supervisor,
            transcribe_tickets: Cache::builder()
                .time_to_live(Duration::from_secs(30))
                .max_capacity(4096)
                .build(),
            user_events: UserEventHub::new(),
            draining: Arc::new(AtomicBool::new(false)),
            shutdown,
        }
    }

    pub fn is_draining(&self) -> bool {
        self.draining.load(Ordering::Acquire)
    }

    pub fn begin_drain(&self) {
        self.draining.store(true, Ordering::SeqCst);
        self.shutdown.cancel();
    }
}
