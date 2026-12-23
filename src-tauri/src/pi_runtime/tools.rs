//! Tool identities on the Pi ↔ host wire. A known name is not an authorization:
//! individual task handlers still enforce their profile, arguments and approvals.
use serde::{Deserialize, Serialize};

/// Display-only hint for `run_repo_command`. Never pass this to a process or approval policy.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RepoCommandPurpose {
    Inspect,
    Test,
    Simulate,
    Typecheck,
    Lint,
    Format,
    Build,
    Diagnose,
    Verify,
}

impl RepoCommandPurpose {
    pub(crate) fn from_args(args: &serde_json::Value) -> Option<Self> {
        let purpose = args.get("purpose")?;
        purpose.as_str()?;
        Self::deserialize(purpose).ok()
    }
}

// Keep serde, TypeScript, repository readers and status labels on the same spelling.
macro_rules! host_tools {
    ($($tool:ident => $wire:literal),+ $(,)?) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
        #[cfg_attr(test, derive(ts_rs::TS))]
        pub enum PiToolName {
            $(#[serde(rename = $wire)] $tool),+
        }

        impl PiToolName {
            #[cfg(test)]
            pub const ALL: &[Self] = &[$(Self::$tool),+];

            pub const fn as_str(self) -> &'static str {
                match self { $(Self::$tool => $wire),+ }
            }
        }
    };
}

host_tools! {
    ReadSkillOverrideDoc => "read_skill_override_doc",
    ReadScopeDiff => "read_scope_diff",
    ReadRepoFile => "read_repo_file",
    SearchRepo => "search_repo",
    CheckCliEnv => "check_cli_env",
    InstallPlatformCli => "install_platform_cli",
    MessageUser => "message_user",
    RunGit => "run_git",
    RunPlatformCli => "run_platform_cli",
    EditRepoFile => "edit_repo_file",
    WriteRepoFile => "write_repo_file",
    RunRepoCommand => "run_repo_command",
    RunProjectShell => "run_project_shell",
    ReadCommandOutput => "read_command_output",
    CommitExactScope => "commit_exact_scope",
    SyncAndPush => "sync_and_push",
    HandoffToRecovery => "handoff_to_recovery",
    ManageSubmitWorktree => "manage_submit_worktree",
    CleanupSubmitDuplicates => "cleanup_submit_duplicates",
    FinalizeSubmitCleanup => "finalize_submit_cleanup",
    RecordActionCheckpoint => "record_action_checkpoint",
    ReadConflictFile => "read_conflict_file",
    WriteConflictResolution => "write_conflict_resolution",
}

impl std::fmt::Display for PiToolName {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

impl PiToolName {
    // Never drop an in-flight commit, rebase, push or worktree cleanup on cancellation.
    pub(super) fn finish_before_cancel(
        self,
        args: &serde_json::Map<String, serde_json::Value>,
    ) -> bool {
        if self == Self::RunGit && args.get("worktreePath").is_some() {
            return matches!(
                args["args"].get(0).and_then(serde_json::Value::as_str),
                Some("add" | "stage" | "commit")
            );
        }
        matches!(
            self,
            Self::CommitExactScope
                | Self::SyncAndPush
                | Self::ManageSubmitWorktree
                // The final block can materialize and checkpoint a complete worktree.
                | Self::WriteConflictResolution
                | Self::CleanupSubmitDuplicates
                | Self::FinalizeSubmitCleanup
        )
    }
}
