//! Cleanup is based on committed transfers, never the latest repair selection alone.
use super::{ActionToolContext, SubmitGroupCheckpoint};
use crate::actions::{
    policy::is_40_hex_sha, session_store::SubmitPathPreflightSnapshot,
    submit_worktree::run_git_bytes,
};
use std::collections::BTreeMap;

pub(in crate::actions::coordinator) fn all_snapshots(
    group: &SubmitGroupCheckpoint,
) -> impl Iterator<Item = &SubmitPathPreflightSnapshot> {
    group
        .commit_receipts
        .iter()
        .flat_map(|r| &r.snapshots)
        .chain(
            group
                .preflight_snapshots
                .iter()
                .filter(|_| group.commit_receipts.is_empty()),
        )
}

/// Project a private cleanup copy. Keep the actual transfer selection unchanged.
pub(super) async fn prepare_cleanup(
    ctx: &ActionToolContext,
    groups: &mut [SubmitGroupCheckpoint],
) -> Result<(), String> {
    let selected = {
        let state = ctx
            .run_state
            .lock()
            .map_err(|_| "Action state unavailable")?;
        state
            .frozen_files
            .iter()
            .flat_map(|f| std::iter::once(f.path.clone()).chain(f.previous_path.clone()))
            .collect::<std::collections::HashSet<_>>()
    };
    for group in groups {
        if !group.has_complete_receipts() {
            return Err(format!(
                "Incomplete original or review receipt for group `{}`. Preserve its files and worktree.",
                group.group_id
            ));
        }
        if group.commit_receipts.len() < 2 {
            continue;
        }
        if all_snapshots(group).any(|s| !selected.contains(&s.path)) {
            return Err(format!(
                "The review history for `{}` includes unselected paths. Keep the drafts and worktree.",
                group.group_id
            ));
        }
        let mut paths = BTreeMap::new();
        for receipt in &group.commit_receipts {
            if !is_40_hex_sha(&receipt.base.head) || !is_40_hex_sha(&receipt.head) {
                return Err("Invalid review commit identity.".into());
            }
            let (ok, parents, _) = run_git_bytes(
                &ctx.root,
                &[
                    "--no-replace-objects",
                    "rev-list",
                    "--parents",
                    "-1",
                    &receipt.head,
                ],
                false,
                true,
            )
            .await?;
            if !ok
                || String::from_utf8_lossy(&parents).trim()
                    != format!("{} {}", receipt.head, receipt.base.head)
            {
                return Err(
                    "Review commit no longer follows its verified base. Preserve both checkouts."
                        .into(),
                );
            }
            for snapshot in &receipt.snapshots {
                // A later review may update the working copy, not silently adopt new staging,
                // change rename pairs, or release a protected partial draft.
                if let Some(old) = paths.insert(snapshot.path.clone(), snapshot.clone())
                    && (old.head_oid != snapshot.head_oid
                        || old.index_oid != snapshot.index_oid
                        || old.index_mode != snapshot.index_mode
                        || old.index_sha256 != snapshot.index_sha256
                        || old.previous_path != snapshot.previous_path
                        || old.range_kind != snapshot.range_kind)
                {
                    return Err(format!(
                        "Original staging or selection changed between submissions of `{}`. Keep the draft.",
                        snapshot.path
                    ));
                }
            }
        }
        group.preflight_snapshots = paths.into_values().collect();
    }
    Ok(())
}
