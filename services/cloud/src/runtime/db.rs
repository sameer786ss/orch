use std::str::FromStr;
use std::time::Duration;

use orch_core::util::now_ms;
use rig_postgres::PostgresSessionStore;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{Connection, PgPool, Postgres, Transaction};

use crate::runtime::config;

#[derive(Clone)]
pub struct Database {
    pub pool: PgPool,
    pub rig_store: PostgresSessionStore,
}

impl Database {
    pub async fn connect(database_url: &str) -> Self {
        let mut connect_opts = PgConnectOptions::from_str(database_url)
            .expect("DATABASE_URL must be a valid PostgreSQL connection string");
        let is_pooler = connect_opts.get_host().contains("-pooler");
        if is_pooler {
            connect_opts = connect_opts.statement_cache_capacity(0);
        }

        let pool = PgPoolOptions::new()
            .min_connections(2)
            .max_connections(config::DB_MAX_CONNECTIONS)
            .acquire_timeout(Duration::from_secs(config::DB_ACQUIRE_TIMEOUT_SECS))
            .idle_timeout(Some(Duration::from_secs(300)))
            .max_lifetime(Some(Duration::from_secs(1800)))
            .test_before_acquire(false)
            .before_acquire(|conn, meta| {
                Box::pin(async move {
                    if meta.idle_for.as_secs() > 30 {
                        conn.ping().await?;
                    }
                    Ok(true)
                })
            })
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

    pub async fn health_check(&self) -> Result<(), String> {
        sqlx::query_scalar::<_, i32>("SELECT 1")
            .fetch_one(&self.pool)
            .await
            .map(|_| ())
            .map_err(|e| format!("database health check failed: {e}"))
    }

    pub async fn reset_stale_runs(&self) {
        let now = now_ms();
        let lease_ms = config::RUN_LEASE_SECS * 1000;
        match sqlx::query(
            r#"
            UPDATE sessions
            SET run_status = 'idle',
                run_id = '',
                cancel_requested = FALSE
            WHERE run_status = 'running'
              AND ($1 - run_heartbeat) >= $2
            "#,
        )
        .bind(now)
        .bind(lease_ms)
        .execute(&self.pool)
        .await
        {
            Ok(result) if result.rows_affected() > 0 => {
                tracing::info!(
                    cleared = result.rows_affected(),
                    "cleared expired session run leases on startup"
                );
            }
            Ok(_) => {}
            Err(error) => {
                tracing::warn!(%error, "failed to clear expired session run leases on startup");
            }
        }
    }

    pub async fn enqueue_pending_deletions_tx(
        tx: &mut Transaction<'_, Postgres>,
        prefixes: &[String],
    ) -> Result<(), String> {
        if prefixes.is_empty() {
            return Ok(());
        }
        let now = now_ms();
        sqlx::query(
            r#"
            INSERT INTO pending_deletions (prefix, attempts, next_retry_at, created_at)
            SELECT elem, 0, $2, $2
            FROM UNNEST($1::TEXT[]) AS elem
            "#,
        )
        .bind(prefixes)
        .bind(now)
        .execute(&mut **tx)
        .await
        .map_err(|e| format!("enqueue pending deletions failed: {e}"))?;
        Ok(())
    }

    pub async fn fetch_due_deletions(&self, limit: i64) -> Result<Vec<(i64, String, i32)>, String> {
        sqlx::query_as(
            r#"
            SELECT id, prefix, attempts
            FROM pending_deletions
            WHERE next_retry_at <= $1
            ORDER BY next_retry_at ASC, id ASC
            LIMIT $2
            "#,
        )
        .bind(now_ms())
        .bind(limit)
        .fetch_all(&self.pool)
        .await
        .map_err(|e| format!("fetch due deletions failed: {e}"))
    }

    pub async fn complete_pending_deletion(&self, id: i64) -> Result<(), String> {
        sqlx::query("DELETE FROM pending_deletions WHERE id = $1")
            .bind(id)
            .execute(&self.pool)
            .await
            .map_err(|e| format!("complete pending deletion failed: {e}"))?;
        Ok(())
    }

    pub async fn reschedule_pending_deletion(&self, id: i64, next_attempts: i32) -> Result<(), String> {
        let backoff_secs = (30i64 << next_attempts.min(8)).min(3600);
        let next_retry = now_ms().saturating_add(backoff_secs * 1000);
        sqlx::query(
            r#"
            UPDATE pending_deletions
            SET attempts = $2,
                next_retry_at = $3
            WHERE id = $1
            "#,
        )
        .bind(id)
        .bind(next_attempts)
        .bind(next_retry)
        .execute(&self.pool)
        .await
        .map_err(|e| format!("reschedule pending deletion failed: {e}"))?;
        Ok(())
    }
}
