use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use dashmap::DashMap;
use jsonwebtoken::DecodingKey;
use moka::future::Cache;
use orch_protocol::models::{CloudFileEntry, GithubRepoDto};
use orchharness::connectors::{
    new_accounts_cache, new_catalog_cache, new_spec_cache, ConnectorAccountsCache,
    ConnectorCatalogCache, ConnectorSpecCache,
};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

use crate::cloud::e2b::SandboxManager;
use crate::cloud::runs::LiveRun;
use crate::local::v1internal::VertexTokenPool;
use crate::shared::auth::CachedUser;
use crate::shared::budget::BudgetStatus;
use crate::shared::config::{self, Config};
use crate::shared::db::{spawn_deletion_sweeper, Database, R2Storage};
use crate::shared::events::UserEventHub;

const USER_AGENT: &str = concat!("OrchCloud/", env!("CARGO_PKG_VERSION"));

#[derive(Clone)]
pub struct ServerState {
    pub config: Arc<Config>,
    pub http: reqwest::Client,
    pub streaming_http: reqwest::Client,
    pub db: Database,
    pub storage: R2Storage,
    pub auth_cache: Cache<[u8; 32], CachedUser>,
    pub auth_key_cache: Cache<(), Arc<HashMap<String, Arc<DecodingKey>>>>,
    pub auth_key_refresh_lock: Arc<Mutex<()>>,
    pub budget_cache: Cache<String, BudgetStatus>,
    pub budget_epoch: Arc<DashMap<String, u64>>,
    pub connector_specs_cache: ConnectorSpecCache,
    pub connector_catalog_cache: ConnectorCatalogCache,
    pub connector_accounts_cache: ConnectorAccountsCache,
    pub connector_auth_configs_cache: Cache<(), Arc<HashMap<String, String>>>,
    pub github_repos_cache: Cache<String, Arc<Vec<GithubRepoDto>>>,
    pub file_index_cache: Cache<String, Arc<Vec<CloudFileEntry>>>,
    pub vertex_pool: VertexTokenPool,
    pub sandbox_manager: SandboxManager,
    pub active_runs: Arc<DashMap<String, Arc<LiveRun>>>,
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
            .build()
            .expect("failed to build http client");
        let streaming_http = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .connect_timeout(Duration::from_secs(config::HTTP_CONNECT_TIMEOUT_SECS))
            .tcp_nodelay(true)
            .build()
            .expect("failed to build streaming http client");
        let db = Database::connect(&config.database_url).await;
        db.reset_stale_runs().await;

        let storage = R2Storage::new(&config.r2);
        let shutdown = CancellationToken::new();
        spawn_deletion_sweeper(db.clone(), storage.clone(), shutdown.clone());

        let vertex_pool = VertexTokenPool::new(&config.antigravity, http.clone());
        let connector_specs_cache = new_spec_cache();
        let connector_catalog_cache = new_catalog_cache();
        let connector_accounts_cache = new_accounts_cache();
        let connector_auth_configs_cache = Cache::builder()
            .time_to_live(Duration::from_secs(300))
            .build();
        let github_repos_cache = Cache::builder()
            .time_to_live(Duration::from_secs(config::GITHUB_REPOS_CACHE_TTL_SECS))
            .max_capacity(config::AUTH_CACHE_CAPACITY)
            .build();
        let file_index_cache = Cache::builder()
            .time_to_live(Duration::from_secs(config::FILE_INDEX_CACHE_TTL_SECS))
            .max_capacity(512)
            .build();

        let config = Arc::new(config);
        let sandbox_manager = SandboxManager::new(
            config.clone(),
            http.clone(),
            streaming_http.clone(),
            db.clone(),
            file_index_cache.clone(),
        );
        Self {
            config,
            http,
            streaming_http,
            db,
            storage,
            auth_cache: Cache::builder()
                .time_to_live(Duration::from_secs(config::AUTH_CACHE_TTL_SECS))
                .max_capacity(config::AUTH_CACHE_CAPACITY)
                .build(),
            auth_key_cache: Cache::builder()
                .time_to_live(Duration::from_secs(3600))
                .max_capacity(1)
                .build(),
            auth_key_refresh_lock: Arc::new(Mutex::new(())),
            budget_cache: Cache::builder()
                .time_to_live(Duration::from_secs(config::BUDGET_CACHE_TTL_SECS))
                .max_capacity(config::AUTH_CACHE_CAPACITY)
                .build(),
            budget_epoch: Arc::new(DashMap::new()),
            connector_specs_cache,
            connector_catalog_cache,
            connector_accounts_cache,
            connector_auth_configs_cache,
            github_repos_cache,
            file_index_cache,
            vertex_pool,
            sandbox_manager,
            active_runs: Arc::new(DashMap::new()),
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
