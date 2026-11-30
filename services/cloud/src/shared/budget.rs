use std::sync::Arc;

use axum::extract::State;
use axum::http::StatusCode;
use axum::{Extension, Json};
use chrono::{Datelike, Utc};
pub use orch_protocol::models::BudgetDto as BudgetStatus;

use crate::shared::auth::VerifiedUser;
use crate::shared::config;
use crate::shared::db::Database;
use crate::shared::error::{ApiError, ApiResult};
use crate::state::ServerState;

fn new_budget(cost_usd: f64, limit_usd: f64, period: &Period) -> BudgetStatus {
    let remaining = (limit_usd - cost_usd).max(0.0);
    BudgetStatus {
        cost_usd,
        limit_usd,
        remaining,
        period: period.id.clone(),
        resets_on: period.resets_on.clone(),
        allowed: remaining > 0.0,
    }
}

fn exceeded_error(status: &BudgetStatus) -> ApiError {
    ApiError::new(
        StatusCode::TOO_MANY_REQUESTS,
        format!(
            "Monthly budget of ${:.2} reached. Used: ${:.2}. Resets {}.",
            status.limit_usd, status.cost_usd, status.resets_on
        ),
    )
    .with_code("BUDGET_EXCEEDED")
    .with_field("cost_usd", status.cost_usd)
    .with_field("limit_usd", status.limit_usd)
    .with_field("period", status.period.clone())
    .with_field("resets_on", status.resets_on.clone())
}

struct Period {
    id: String,
    resets_on: String,
}

fn current_period() -> Period {
    let today = Utc::now().date_naive();
    let (next_year, next_month) = if today.month() == 12 {
        (today.year() + 1, 1)
    } else {
        (today.year(), today.month() + 1)
    };
    Period {
        id: format!("{:04}-{:02}", today.year(), today.month()),
        resets_on: format!("{next_year:04}-{next_month:02}-01"),
    }
}

impl Database {
    /// Read-only budget lookup (never mutates/upserts on reads).
    async fn budget_cost(&self, user_id: &str, period: &Period) -> Result<(f64, f64), String> {
        let row: Option<(f64, f64, String)> = sqlx::query_as(
            "SELECT cost_usd, limit_usd, period FROM budget WHERE user_id = $1",
        )
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| format!("budget query failed: {e}"))?;

        let Some((cost, limit, stored_period)) = row else {
            return Ok((0.0, config::DEFAULT_BUDGET_LIMIT_USD));
        };
        if !limit.is_finite() || limit < 0.0 {
            return Err("budget limit_usd must be a finite non-negative number".to_string());
        }
        let effective_cost = if stored_period == period.id { cost } else { 0.0 };
        Ok((effective_cost, limit))
    }

    async fn add_budget_cost(
        &self,
        user_id: &str,
        period: &Period,
        cost_usd: f64,
    ) -> Result<f64, String> {
        let (total,): (f64,) = sqlx::query_as(
            r#"
            INSERT INTO budget (user_id, cost_usd, limit_usd, period)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (user_id) DO UPDATE
            SET cost_usd = CASE WHEN budget.period = EXCLUDED.period THEN budget.cost_usd + EXCLUDED.cost_usd ELSE EXCLUDED.cost_usd END,
                period = EXCLUDED.period
            RETURNING cost_usd
            "#,
        )
        .bind(user_id)
        .bind(cost_usd)
        .bind(config::DEFAULT_BUDGET_LIMIT_USD)
        .bind(&period.id)
        .fetch_one(&self.pool)
        .await
        .map_err(|e| format!("budget increment failed: {e}"))?;

        Ok(total)
    }
}

#[utoipa::path(
    get,
    path = "/budget",
    responses((status = 200, body = BudgetStatus))
)]
pub async fn handle(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
) -> ApiResult<Json<BudgetStatus>> {
    Ok(Json(state.budget(&user.id).await?))
}

impl ServerState {
    pub async fn budget(&self, user_id: &str) -> ApiResult<BudgetStatus> {
        let period = current_period();
        if let Some(cached) = self.budget_cache.get(user_id).await {
            if cached.period == period.id {
                return Ok(cached);
            }
            self.budget_cache.invalidate(user_id).await;
        }

        let epoch_before = self
            .budget_epoch
            .get(user_id)
            .map(|e| *e)
            .unwrap_or(0);
        let db = self.db.clone();
        let uid = user_id.to_string();
        let status = self
            .budget_cache
            .try_get_with(uid.clone(), async move {
                let p = current_period();
                let (cost, limit) = db.budget_cost(&uid, &p).await?;
                Ok::<_, String>(new_budget(cost, limit, &p))
            })
            .await
            .map_err(|err: Arc<String>| ApiError::internal(err.as_str()))?;

        // If a cost write raced with our read, evict the potentially stale cache entry.
        let epoch_after = self
            .budget_epoch
            .get(user_id)
            .map(|e| *e)
            .unwrap_or(0);
        if epoch_after != epoch_before {
            self.budget_cache.invalidate(user_id).await;
        }
        Ok(status)
    }

    pub async fn require_budget(&self, user_id: &str) -> ApiResult<BudgetStatus> {
        let status = self.budget(user_id).await?;
        if status.allowed {
            Ok(status)
        } else {
            Err(exceeded_error(&status))
        }
    }

    pub async fn record_cost(&self, user_id: &str, cost_usd: f64) -> Option<f64> {
        if !cost_usd.is_finite() || cost_usd <= 0.0 {
            return None;
        }
        let period = current_period();
        let outcome = match self.db.add_budget_cost(user_id, &period, cost_usd).await {
            Ok(total) => Some(total),
            Err(error) => {
                tracing::error!(user = user_id, %error, "failed to record usage cost");
                None
            }
        };
        self.budget_epoch
            .entry(user_id.to_string())
            .and_modify(|e| *e = e.wrapping_add(1))
            .or_insert(1);
        self.budget_cache.invalidate(user_id).await;
        self.user_events.emit_budget_changed(user_id);
        outcome
    }
}
