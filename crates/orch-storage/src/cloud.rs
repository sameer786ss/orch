use orch_protocol::{OrchResult, PushPlatform};
use serde_json::Value;
use sqlx::FromRow;
use sqlx::postgres::PgPool;
use sqlx::types::Json;

use crate::types::{
    AuthHandoffRecord, PhoneClaimResult, StoredPushEndpoint, UpsertPushEndpointInput,
};
use crate::{db_err, is_unique_violation, now_iso, now_millis};

/// Push endpoints kept per user; older registrations are dropped.
const MAX_PUSH_ENDPOINTS_PER_USER: i64 = 10;

/// Cloud-only tables (auth, billing, push) that exist only in PostgreSQL.
#[derive(Debug, Clone)]
pub struct CloudStore {
    pool: PgPool,
}

#[derive(FromRow)]
struct HandoffRow {
    code_challenge: String,
    firebase_uid: String,
    expires_at: i64,
}

#[derive(FromRow)]
struct PushEndpointRow {
    id: String,
    #[sqlx(try_from = "String")]
    platform: PushPlatform,
    fcm_token: Option<String>,
    web_subscription_json: Option<Json<Value>>,
}

impl CloudStore {
    pub(crate) const fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    /// Binds a phone hash to a Firebase user. A phone already bound to another user is rejected
    /// by the primary key; a user changing their phone moves their row to the new hash.
    pub async fn claim_verified_phone(
        &self,
        phone_hash: &str,
        firebase_uid: &str,
    ) -> OrchResult<PhoneClaimResult> {
        let res = sqlx::query(
            "INSERT INTO verified_users (phone_hash, firebase_uid, created_at)
             VALUES ($1, $2, $3)
             ON CONFLICT (firebase_uid) DO UPDATE SET phone_hash = excluded.phone_hash",
        )
        .bind(phone_hash)
        .bind(firebase_uid)
        .bind(now_iso())
        .execute(&self.pool)
        .await;
        match res {
            Ok(_) => Ok(PhoneClaimResult::Claimed),
            Err(err) if is_unique_violation(&err) => Ok(PhoneClaimResult::AlreadyClaimed),
            Err(err) => Err(db_err(err)),
        }
    }

    pub async fn create_auth_handoff(
        &self,
        code: &str,
        code_challenge: &str,
        firebase_uid: &str,
        expires_at_ms: i64,
    ) -> OrchResult<()> {
        sqlx::query("DELETE FROM auth_handoffs WHERE expires_at < $1")
            .bind(now_millis())
            .execute(&self.pool)
            .await
            .map_err(db_err)?;
        sqlx::query(
            "INSERT INTO auth_handoffs (code, code_challenge, firebase_uid, expires_at)
             VALUES ($1, $2, $3, $4)",
        )
        .bind(code)
        .bind(code_challenge)
        .bind(firebase_uid)
        .bind(expires_at_ms)
        .execute(&self.pool)
        .await
        .map_err(db_err)?;
        Ok(())
    }

    /// One-time read: the code is deleted whether or not it is still valid.
    pub async fn consume_auth_handoff(&self, code: &str) -> OrchResult<Option<AuthHandoffRecord>> {
        let row: Option<HandoffRow> = sqlx::query_as(
            "DELETE FROM auth_handoffs WHERE code = $1
             RETURNING code_challenge, firebase_uid, expires_at",
        )
        .bind(code)
        .fetch_optional(&self.pool)
        .await
        .map_err(db_err)?;
        Ok(row.map(|r| AuthHandoffRecord {
            code_challenge: r.code_challenge,
            firebase_uid: r.firebase_uid,
            expires_at: r.expires_at,
        }))
    }

    pub async fn budget_spent_micro(&self, user_id: &str, month_start: &str) -> OrchResult<i64> {
        let spent: Option<i64> = sqlx::query_scalar(
            "SELECT spent_micro_usd FROM budget_usage WHERE user_id = $1 AND month_start = $2",
        )
        .bind(user_id)
        .bind(month_start)
        .fetch_optional(&self.pool)
        .await
        .map_err(db_err)?;
        Ok(spent.unwrap_or(0))
    }

    /// Adds spend atomically and returns the new monthly total.
    pub async fn add_budget_spend(
        &self,
        user_id: &str,
        month_start: &str,
        micro_usd: i64,
        input_tokens: i64,
        output_tokens: i64,
    ) -> OrchResult<i64> {
        sqlx::query_scalar(
            "INSERT INTO budget_usage (user_id, month_start, spent_micro_usd, input_tokens, output_tokens, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (user_id, month_start) DO UPDATE SET
                 spent_micro_usd = budget_usage.spent_micro_usd + excluded.spent_micro_usd,
                 input_tokens = budget_usage.input_tokens + excluded.input_tokens,
                 output_tokens = budget_usage.output_tokens + excluded.output_tokens,
                 updated_at = excluded.updated_at
             RETURNING spent_micro_usd",
        )
        .bind(user_id)
        .bind(month_start)
        .bind(micro_usd)
        .bind(input_tokens)
        .bind(output_tokens)
        .bind(now_iso())
        .fetch_one(&self.pool)
        .await
        .map_err(db_err)
    }

    /// Registers a push endpoint for `user_id`, taking it over from any previous owner,
    /// and keeps only the most recent endpoints per user.
    pub async fn upsert_push_endpoint(&self, input: &UpsertPushEndpointInput) -> OrchResult<()> {
        let mut tx = self.pool.begin().await.map_err(db_err)?;
        sqlx::query(
            "INSERT INTO push_endpoints (id, user_id, platform, fcm_token, web_subscription_json, device_label, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (id) DO UPDATE SET
                 user_id = excluded.user_id,
                 platform = excluded.platform,
                 fcm_token = excluded.fcm_token,
                 web_subscription_json = excluded.web_subscription_json,
                 device_label = excluded.device_label,
                 updated_at = excluded.updated_at",
        )
        .bind(&input.id)
        .bind(&input.user_id)
        .bind(input.platform.as_str())
        .bind(&input.fcm_token)
        .bind(input.web_subscription.as_ref().map(Json))
        .bind(&input.device_label)
        .bind(now_iso())
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
        sqlx::query(
            "DELETE FROM push_endpoints WHERE user_id = $1 AND id NOT IN (
                 SELECT id FROM push_endpoints WHERE user_id = $1 ORDER BY updated_at DESC LIMIT $2
             )",
        )
        .bind(&input.user_id)
        .bind(MAX_PUSH_ENDPOINTS_PER_USER)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
        tx.commit().await.map_err(db_err)
    }

    pub async fn list_push_endpoints(&self, user_id: &str) -> OrchResult<Vec<StoredPushEndpoint>> {
        let rows: Vec<PushEndpointRow> = sqlx::query_as(
            "SELECT id, platform, fcm_token, web_subscription_json FROM push_endpoints WHERE user_id = $1",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await
        .map_err(db_err)?;
        Ok(rows
            .into_iter()
            .map(|r| StoredPushEndpoint {
                id: r.id,
                platform: r.platform,
                fcm_token: r.fcm_token,
                web_subscription: r.web_subscription_json.map(|j| j.0),
            })
            .collect())
    }

    pub async fn delete_push_endpoint(&self, id: &str) -> OrchResult<()> {
        sqlx::query("DELETE FROM push_endpoints WHERE id = $1")
            .bind(id)
            .execute(&self.pool)
            .await
            .map_err(db_err)?;
        Ok(())
    }
}
