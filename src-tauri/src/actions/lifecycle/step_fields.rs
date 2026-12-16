//! v4 compatibility: older Picket versions fail the entire file on an unknown
//! `step` tag, but ignore additional fields. Only one step exists in memory.
use super::{PendingDecision, SessionStep};
use serde::{Deserialize, Deserializer, Serialize, Serializer};

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fields {
    #[serde(skip_serializing_if = "Option::is_none")]
    step: Option<SessionStep>,
    #[serde(skip_serializing_if = "Option::is_none")]
    host_decision: Option<PendingDecision>,
    // Compatibility projection only; it is not a second runtime permission.
    #[serde(default)]
    can_retry_remaining: bool,
}

pub(crate) fn serialize<S: Serializer>(
    step: &Option<SessionStep>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    let mut fields = Fields::default();
    match step {
        Some(SessionStep::Awaiting(decision)) => fields.host_decision = Some(decision.clone()),
        other => fields.step.clone_from(other),
    }
    fields.can_retry_remaining = matches!(
        fields.host_decision,
        Some(PendingDecision::RemainingCommits)
    );
    fields.serialize(serializer)
}

pub(crate) fn deserialize<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<SessionStep>, D::Error> {
    let fields = Fields::deserialize(deserializer)?;
    // Never let an additional decision override an execution or completion record.
    Ok(fields
        .step
        .or_else(|| fields.host_decision.map(SessionStep::Awaiting))
        .or_else(|| {
            fields
                .can_retry_remaining
                .then_some(SessionStep::Awaiting(PendingDecision::RemainingCommits))
        }))
}
