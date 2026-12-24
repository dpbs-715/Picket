//! Model wait time only: a host tool (including a decision) never consumes this clock.
use super::{PiToolExecutionResult, process::MAX_TASK_TOTAL_TIMEOUT};
use std::{collections::HashSet, time::Duration};

const PROGRESS_ALLOWANCE: Duration = Duration::from_secs(300);
const ACTION_CEILING: Duration = Duration::from_secs(1800);
const CHECKPOINT_WINDOW: Duration = Duration::from_secs(120);

pub(super) struct ModelBudget {
    pub remaining: Duration,
    pub limit: Duration,
    extendable: bool,
    milestones: HashSet<String>,
    warned: bool,
}

impl ModelBudget {
    pub fn new(idle: Duration, custom_action: bool) -> Self {
        let limit = if idle < Duration::from_secs(5) {
            idle.saturating_mul(8)
        } else {
            MAX_TASK_TOTAL_TIMEOUT.max(idle)
        };
        Self {
            remaining: limit,
            limit,
            extendable: custom_action,
            milestones: HashSet::new(),
            warned: false,
        }
    }

    pub fn charge(&mut self, elapsed: Duration) {
        self.remaining = self.remaining.saturating_sub(elapsed);
    }

    pub fn checkpoint_due(&mut self) -> bool {
        if !self.extendable || self.warned || self.remaining > CHECKPOINT_WINDOW {
            return false;
        }
        self.warned = true;
        true
    }

    pub fn observe(&mut self, outcome: &PiToolExecutionResult) {
        // Only native receipts set this field, never model arguments, stdout or a
        // record_action_checkpoint claim. Re-reading a receipt earns no extra time.
        if !self.extendable || self.limit >= ACTION_CEILING || outcome.is_error || !outcome.ok {
            return;
        }
        let Some(id) = outcome
            .details
            .as_ref()
            .and_then(|d| d["savedSubmitMilestone"].as_str())
        else {
            return;
        };
        if !id.is_empty() && self.milestones.insert(id.to_owned()) {
            let extra = PROGRESS_ALLOWANCE.min(ACTION_CEILING - self.limit);
            self.remaining += extra;
            self.limit += extra;
            self.warned = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_distinct_saved_progress_extends_custom_actions_with_a_hard_ceiling() {
        let mut budget = ModelBudget::new(Duration::from_secs(120), true);
        let mut other = ModelBudget::new(Duration::from_secs(90), false);
        let mut result =
            PiToolExecutionResult::success(r#"{"savedSubmitMilestone":"not trusted"}"#);
        budget.charge(Duration::from_secs(490));
        budget.observe(&result);
        assert_eq!(budget.remaining, Duration::from_secs(110));
        assert!(budget.checkpoint_due());
        assert!(!budget.checkpoint_due());
        result.details = Some(serde_json::json!({"savedSubmitMilestone":"first"}));
        result.is_error = true;
        budget.observe(&result);
        assert_eq!(budget.limit, MAX_TASK_TOTAL_TIMEOUT);
        result.is_error = false;
        other.observe(&result);
        assert_eq!(other.limit, MAX_TASK_TOTAL_TIMEOUT);
        budget.observe(&result);
        budget.observe(&result);
        assert_eq!(budget.remaining, Duration::from_secs(410));
        budget.charge(PROGRESS_ALLOWANCE);
        assert!(budget.checkpoint_due());
        for id in 1..10 {
            result.details = Some(serde_json::json!({"savedSubmitMilestone":id.to_string()}));
            budget.observe(&result);
        }
        assert_eq!(budget.limit, ACTION_CEILING);
        budget.charge(ACTION_CEILING);
        assert!(budget.remaining.is_zero());
    }
}
