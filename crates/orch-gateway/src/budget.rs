use chrono::{Datelike, Utc};
use orch_protocol::{BudgetStatusDto, MONTHLY_BUDGET_MICRO_USD, OrchResult, turn_cost_micro_usd};
use orch_storage::CloudStore;

fn current_month_start_utc() -> String {
    let now = Utc::now();
    format!("{:04}-{:02}-01", now.year(), now.month())
}

/// Monthly per-user compute credit, tracked in micro-USD.
#[derive(Debug, Clone)]
pub struct BudgetService {
    store: CloudStore,
}

impl BudgetService {
    #[must_use]
    pub const fn new(store: CloudStore) -> Self {
        Self { store }
    }

    pub async fn get_status(&self, user_id: &str) -> OrchResult<BudgetStatusDto> {
        let month = current_month_start_utc();
        let spent = self.store.budget_spent_micro(user_id, &month).await?;
        Ok(BudgetStatusDto::from_micro(month, spent, MONTHLY_BUDGET_MICRO_USD))
    }

    pub async fn assert_available(&self, user_id: &str) -> OrchResult<()> {
        self.get_status(user_id).await?.ensure_available()
    }

    /// Charges a model call and returns the updated status.
    pub async fn record_usage(
        &self,
        user_id: &str,
        model_id: &str,
        input_tokens: i64,
        output_tokens: i64,
    ) -> OrchResult<BudgetStatusDto> {
        let month = current_month_start_utc();
        let cost = turn_cost_micro_usd(model_id, input_tokens, output_tokens);
        let spent = self
            .store
            .add_budget_spend(user_id, &month, cost, input_tokens.max(0), output_tokens.max(0))
            .await?;
        Ok(BudgetStatusDto::from_micro(month, spent, MONTHLY_BUDGET_MICRO_USD))
    }
}
