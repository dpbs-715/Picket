#[cfg(test)]
mod contract_tests;
mod process;
mod protocol;
mod supervisor;
#[cfg(test)]
mod tests;
mod tools;

#[cfg(test)]
pub(crate) use process::{MAX_LINE_BYTES, PROTOCOL_VERSION};
#[cfg(any(test, feature = "smoke-harness"))]
pub use protocol::PiEvent;
pub use protocol::{
    CustomActionRunMode, OutputReviewIntent, PiCommand, PiConflictFileSummary, PiPlanFileEntry,
    PiProviderSpec, PiTaskOutcome, PiToolExecutionResult, RequestContext,
};
#[cfg(feature = "smoke-harness")]
pub use supervisor::ProbeReport;
pub use supervisor::{PiPaths, PiSupervisor};
pub use tools::PiToolName;
pub(crate) use tools::RepoCommandPurpose;
