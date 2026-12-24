use chrono::{Datelike, Utc};
use orch_protocol::{
    BudgetStatusDto, MONTHLY_BUDGET_USD, OrchError, OrchResult, compute_turn_cost_usd, error_codes,
};
use orch_storage::PgStorage;
use rust_decimal::Decimal;

#[must_use]
pub fn current_month_start_utc() -> String {
    let now = Utc::now();
    format!("{:04}-{:02}-01", now.year(), now.month())
}

#[derive(Debug, Clone)]
pub struct BudgetService {
    storage: PgStorage,
}

impl BudgetService {
    #[must_use]
    pub const fn new(storage: PgStorage) -> Self {
        Self { storage }
    }

    pub async fn get_status(&self, user_id: &str) -> OrchResult<BudgetStatusDto> {
        self.storage
            .get_budget_status(user_id, &current_month_start_utc(), MONTHLY_BUDGET_USD)
            .await
    }

    pub async fn assert_available(&self, user_id: &str) -> OrchResult<BudgetStatusDto> {
        let status = self.get_status(user_id).await?;
        if status.exceeded {
            return Err(OrchError::rate_limited(
                format!(
                    "Monthly free compute credit of ${:.2} reached. Resets on the 1st of next month.",
                    status.limit_usd
                ),
                error_codes::BUDGET_EXCEEDED,
            ));
        }
        Ok(status)
    }

    pub async fn record_usage(
        &self,
        user_id: &str,
        input_tokens: i64,
        output_tokens: i64,
        cost_total: Option<f64>,
        model_id: Option<&str>,
    ) -> OrchResult<BudgetStatusDto> {
        let input = input_tokens.max(0);
        let output = output_tokens.max(0);
        let delta_f64 = match cost_total {
            Some(c) if c > 0.0 => c,
            _ => compute_turn_cost_usd(model_id, input, output),
        };
        if delta_f64 <= 0.0 {
            return self.get_status(user_id).await;
        }
        let delta_usd = Decimal::from_f64_retain(delta_f64).unwrap_or(Decimal::ZERO);
        if delta_usd <= Decimal::ZERO {
            return self.get_status(user_id).await;
        }

        self.storage
            .add_budget_usage(
                user_id,
                &current_month_start_utc(),
                delta_usd,
                input,
                output,
                MONTHLY_BUDGET_USD,
            )
            .await
    }
}
