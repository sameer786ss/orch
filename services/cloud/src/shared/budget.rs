use axum::extract::State;
use axum::http::StatusCode;
use axum::{Extension, Json};
use chrono::{Datelike, Utc};
use serde::Serialize;

use crate::shared::auth::VerifiedUser;
use crate::shared::config;
use crate::shared::db::Database;
use crate::shared::error::{ApiError, ApiResult};
use crate::state::ServerState;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetStatus {
    pub cost_usd: f64,
    pub limit_usd: f64,
    pub remaining: f64,
    pub period: String,
    pub resets_on: String,
    pub allowed: bool,
}

impl BudgetStatus {
    fn new(cost_usd: f64, limit_usd: f64, period: &Period) -> Self {
        let remaining = (limit_usd - cost_usd).max(0.0);
        Self {
            cost_usd,
            limit_usd,
            remaining,
            period: period.id.clone(),
            resets_on: period.resets_on.clone(),
            allowed: remaining > 0.0,
        }
    }

    pub fn exceeded_error(&self) -> ApiError {
        ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            format!(
                "Monthly budget of ${:.2} reached. Used: ${:.2}. Resets {}.",
                self.limit_usd, self.cost_usd, self.resets_on
            ),
        )
        .with_code("BUDGET_EXCEEDED")
        .with_field("cost_usd", self.cost_usd)
        .with_field("limit_usd", self.limit_usd)
        .with_field("period", self.period.clone())
        .with_field("resets_on", self.resets_on.clone())
    }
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
    async fn budget_cost(&self, user_id: &str, period: &Period) -> Result<(f64, f64), String> {
        let row: (f64, f64) = sqlx::query_as(
            r#"
            INSERT INTO budget (user_id, cost_usd, limit_usd, period)
            VALUES ($1, 0.0, $2, $3)
            ON CONFLICT (user_id) DO UPDATE
            SET cost_usd = CASE WHEN budget.period = EXCLUDED.period THEN budget.cost_usd ELSE 0.0 END,
                period = EXCLUDED.period
            RETURNING cost_usd, limit_usd
            "#,
        )
        .bind(user_id)
        .bind(config::DEFAULT_BUDGET_LIMIT_USD)
        .bind(&period.id)
        .fetch_one(&self.pool)
        .await
        .map_err(|e| format!("budget query failed: {e}"))?;

        let (cost, limit) = row;
        if !limit.is_finite() || limit < 0.0 {
            return Err("budget limit_usd must be a finite non-negative number".to_string());
        }
        Ok((cost, limit))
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

pub async fn handle(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
) -> ApiResult<Json<BudgetStatus>> {
    Ok(Json(state.budget(&user.id).await?))
}

impl ServerState {
    pub async fn budget(&self, user_id: &str) -> ApiResult<BudgetStatus> {
        if let Some(cached) = self.budget_cache.get(user_id).await {
            return Ok(cached);
        }
        let period = current_period();
        let (cost, limit) = self.db.budget_cost(user_id, &period).await?;
        let status = BudgetStatus::new(cost, limit, &period);
        self.budget_cache
            .insert(user_id.to_string(), status.clone())
            .await;
        Ok(status)
    }

    pub async fn require_budget(&self, user_id: &str) -> ApiResult<BudgetStatus> {
        let status = self.budget(user_id).await?;
        if status.allowed {
            Ok(status)
        } else {
            Err(status.exceeded_error())
        }
    }

    pub async fn record_cost(&self, user_id: &str, cost_usd: f64) -> Option<f64> {
        if cost_usd <= 0.0 {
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
        self.budget_cache.invalidate(user_id).await;
        outcome
    }
}
