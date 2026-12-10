use std::str::FromStr;
use std::time::Duration;

use rig_postgres::PostgresSessionStore;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::PgPool;

use crate::runtime::config;

#[derive(Clone)]
pub struct Database {
    pub pool: PgPool,
    pub rig_store: PostgresSessionStore,
}

impl Database {
    pub async fn connect(database_url: &str) -> Self {
        let connect_opts = PgConnectOptions::from_str(database_url)
            .expect("DATABASE_URL must be a valid PostgreSQL connection string")
            .statement_cache_capacity(0);
        let is_pooler = connect_opts.get_host().contains("-pooler");

        let pool = PgPoolOptions::new()
            .min_connections(0)
            .max_connections(config::DB_MAX_CONNECTIONS)
            .acquire_timeout(Duration::from_secs(config::DB_ACQUIRE_TIMEOUT_SECS))
            .idle_timeout(Some(Duration::from_secs(config::DB_IDLE_TIMEOUT_SECS)))
            .max_lifetime(Some(Duration::from_secs(config::DB_MAX_LIFETIME_SECS)))
            .test_before_acquire(false)
            .connect_with(connect_opts)
            .await
            .expect("failed to connect to PostgreSQL database");

        let mut migrator = sqlx::migrate!("./migrations");
        if is_pooler {
            migrator.set_locking(false);
        }
        migrator
            .run(&pool)
            .await
            .expect("failed to run PostgreSQL migrations");

        let rig_store = PostgresSessionStore::open(pool.clone())
            .await
            .expect("failed to initialize rig-postgres session store");

        Self { pool, rig_store }
    }

    pub fn is_ready(&self) -> bool {
        !self.pool.is_closed()
    }
}
