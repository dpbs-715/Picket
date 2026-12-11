//! A separate, tool-less model request for intent review of a verified ignored output.

use super::tools_workspace::sha256_hex;
use crate::{
    i18n::LanguageKind,
    pi_runtime::{
        OutputReviewIntent, PiCommand, PiPaths, PiProviderSpec, PiSupervisor, PiTaskOutcome,
        RequestContext,
    },
};
use serde::Deserialize;
use std::time::Duration;

const REVIEW_IDLE_TIMEOUT: Duration = Duration::from_secs(12);
const REVIEW_DEADLINE: Duration = Duration::from_secs(20);
const MAX_INTENT_BYTES: usize = 16 * 1024;
const MAX_DECISION_BYTES: usize = 128;

pub(super) struct OutputReviewer {
    pub(super) supervisor: PiSupervisor,
    pub(super) paths: PiPaths,
    pub(super) model: PiProviderSpec,
    pub(super) context: RequestContext,
    pub(super) intent: OutputReviewIntent,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum OutputDecision {
    Allow,
    #[default]
    Confirm,
    Deny,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DecisionReply {
    decision: OutputDecision,
}

fn interpret(text: &str) -> OutputDecision {
    if text.len() > MAX_DECISION_BYTES {
        return OutputDecision::Confirm;
    }
    serde_json::from_str::<DecisionReply>(text)
        .map(|reply| reply.decision)
        .unwrap_or_default()
}

impl OutputReviewer {
    pub(super) async fn review(
        &self,
        run_id: &str,
        call_id: &str,
        path: &str,
        locale: LanguageKind,
    ) -> OutputDecision {
        let intent_size = self.intent.action_prompt.len()
            + self.intent.extra_prompt.len()
            + self.intent.follow_up_prompt.as_ref().map_or(0, String::len);
        if intent_size > MAX_INTENT_BYTES {
            // Never omit a later restriction to make a review fit.
            return OutputDecision::Confirm;
        }
        let request_id = format!(
            "output-review-{}",
            sha256_hex(format!("{run_id}\0{call_id}").as_bytes())
        );
        let command = PiCommand::ReviewIgnoredOutput {
            request_id: request_id.clone(),
            context: self.context.clone(),
            model: Box::new(self.model.clone()),
            path: path.into(),
            intent: self.intent.clone(),
            locale,
        };
        let outcome = tokio::time::timeout(
            REVIEW_DEADLINE,
            self.supervisor.run_task(
                &self.paths,
                request_id,
                self.context.clone(),
                &command,
                REVIEW_IDLE_TIMEOUT,
                Some(&self.model.api_key),
                |_| Ok(()),
            ),
        )
        .await;
        match outcome {
            Ok(Ok(PiTaskOutcome::Completed { text })) => interpret(&text),
            _ => OutputDecision::Confirm,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_the_exact_decision_contract() {
        assert_eq!(interpret(r#"{"decision":"allow"}"#), OutputDecision::Allow);
        assert_eq!(interpret(r#"{"decision":"deny"}"#), OutputDecision::Deny);
        for malformed in [
            "allow",
            r#"{"decision":"allow","path":"other.md"}"#,
            r#"{"decision":"allow","decision":"deny"}"#,
            r#"{"decision":"ok"}"#,
            "{\"decision\":\"allow\"} approved",
        ] {
            assert_eq!(interpret(malformed), OutputDecision::Confirm);
        }
    }
}
