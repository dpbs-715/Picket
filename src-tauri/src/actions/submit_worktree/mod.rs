//! Controlled isolated worktree engine for Phase 3 `submit` multi-group workflows.
//!
//! Enforces:
//! - Only authorized selected files (never unselected files or `Local Keep`) can be transferred.
//! - Partially staged files transfer ONLY their staged index content, leaving unstaged drafts untouched.
//! - Exact preflight snapshots of original index + working-tree entries are recorded for Step 5 cleanup.
//! - Isolated worktrees live under `<storage_dir>/submit-worktrees/<repo_id>/` (`0700`) so they never
//!   pollute user directories and survive OS restarts for cross-restart reconciliation.
//! - Worktree removal verifies Picket ownership, unlocked state, verified HEAD SHA, absence of active
//!   Git operations and the provenance of ignored outputs. Only verified build output or
//!   verified, backed-up command artifacts can accompany non-force worktree removal.

mod commit;
mod conflict;
mod create;
mod inspect;
mod outputs;
mod remove;
mod reuse;
mod transfer;

pub use commit::{IsolatedCommitError, commit_in_isolated_worktree};
pub(crate) use conflict::TransferConflict;
pub(crate) use create::{
    CreatedSubmitWorktree, PreparedTransfer, isolated_submit_dir, prepare_transfer,
};
pub(crate) use inspect::{
    inspect_index_stage_entry, inspect_worktree_entry, run_git_bytes, sha256_hex,
    validate_repo_relative_path,
};
pub(crate) use outputs::{BeforeCommand, Owner, TemporaryWorktree};
pub(crate) use remove::{
    RemovalCheck, local_branch_tip, remove_verification_tree, try_safe_delete_local_branch,
    verification_entry,
};
pub use remove::{
    RemoveSubmitWorktreeResult, parse_worktree_list, remove_verified_submit_worktree,
};
pub(crate) use reuse::{
    ReviewTransfer, verify_resolved_worktree, verify_review_sources, verify_review_worktree,
};
