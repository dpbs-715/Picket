//! A cleanup grant belongs to one run and one set of submitted commits. It is not a
//! general-purpose pull permission and is never reconstructed from a checkpoint.
use super::context::{ActionToolContext, push_timeline_step};
use crate::{
    actions::{
        cli_env::redact_sensitive_cli_output,
        session_store::{SubmitBranchSync, SubmitCleanupRecord, SubmitSessionLedger},
    },
    i18n::{LanguageKind, actions::submit as copy},
    repository::local_git::UpstreamUpdate,
};

pub(super) struct ApprovedUpstream {
    source: SubmissionSource,
    address_hash: Option<String>,
}

impl ApprovedUpstream {
    pub(super) async fn capture(
        ctx: &ActionToolContext,
        ledger: &SubmitSessionLedger,
    ) -> Option<Self> {
        if ledger.cleanup.is_some() {
            return None;
        }
        let source = SubmissionSource::for_cleanup(ledger)?;
        let address_hash = ctx
            .store
            .remote_address_hash(&ctx.target, &source.remote, ctx.locale)
            .await;
        Some(Self {
            source,
            address_hash,
        })
    }
}

#[derive(PartialEq, Eq)]
struct SubmissionSource {
    branch: String,
    head: String,
    remote: String,
    commits: Vec<String>,
}

impl SubmissionSource {
    fn for_cleanup(ledger: &SubmitSessionLedger) -> Option<Self> {
        let branch = ledger.original_branch.as_ref()?;
        let target = ledger
            .first_target
            .as_ref()
            .or_else(|| ledger.promotion.as_ref().map(|p| &p.source_branch))?;
        let remote = ledger.groups.first()?.remote.as_ref()?;
        let base = format!("{remote}/{branch}");
        if target != branch
            || branch == "HEAD"
            || ledger.groups.iter().any(|group| {
                group.remote.as_ref() != Some(remote)
                    || group.preflight_snapshots.is_empty()
                    || group
                        .base_ref
                        .as_deref()
                        .is_none_or(|r| r.strip_prefix("refs/remotes/").unwrap_or(r) != base)
            })
        {
            return None;
        }
        Some(Self {
            branch: branch.clone(),
            head: ledger.original_head.clone()?,
            remote: remote.clone(),
            commits: ledger
                .groups
                .iter()
                .map(|group| group.verified_head_sha.clone())
                .collect::<Option<_>>()?,
        })
    }

    fn merged(&self, ledger: &SubmitSessionLedger) -> bool {
        if Self::for_cleanup(ledger).as_ref() != Some(self)
            || !ledger
                .groups
                .iter()
                .all(|g| g.pr_state.as_deref() == Some("merged"))
        {
            return false;
        }
        match &ledger.promotion {
            Some(p) => {
                p.source_branch == self.branch
                    && p.pr_state.as_deref() == Some("merged")
                    && ledger
                        .final_target
                        .as_ref()
                        .is_none_or(|target| target == &p.target_branch)
            }
            None => ledger.final_target.is_none() && ledger.workflow_kind != "submitPromote",
        }
    }
}

impl ActionToolContext {
    // Run after successful completion only, while still holding the original action's write lease.
    pub(super) async fn finish_upstream_update(&self) {
        let (approved, address_hash, metadata, ledger) = {
            let Ok(mut state) = self.run_state.lock() else {
                return;
            };
            let Some(ApprovedUpstream {
                source: approved,
                address_hash,
            }) = state.pending_upstream.take()
            else {
                return;
            };
            if state.user_cancelled
                || state.settled_reply.is_some()
                || state.branch != approved.branch
                || state.initial_head.as_ref() != Some(&approved.head)
                || !approved.merged(&state.submit_ledger)
                || !state.submit_ledger.groups.iter().all(|group| {
                    state.commits.iter().any(|committed| {
                        Some(&committed.oid) == group.verified_head_sha.as_ref()
                            && Some(&committed.branch) == group.branch.as_ref()
                    })
                })
                || !state
                    .submit_ledger
                    .cleanup
                    .as_ref()
                    .is_some_and(|c| c.sync.is_none() && c.retained_paths.is_empty())
            {
                return;
            }
            (
                approved,
                address_hash,
                state.git_metadata_id.clone(),
                state.submit_ledger.clone(),
            )
        };
        let active = || {
            self.coordinator
                .inner
                .active_pi_requests
                .lock()
                .is_ok_and(|requests| {
                    requests
                        .get(&self.run_id)
                        .is_none_or(|request| !request.cancelled && request.id == self.request_id)
                })
                && self.run_state.lock().is_ok_and(|state| {
                    !state.user_cancelled
                        && state.settled_reply.is_none()
                        && state.submit_ledger == ledger
                })
        };
        let mut commits: Vec<_> = approved.commits.iter().map(String::as_str).collect();
        if let Some(head) = ledger
            .promotion
            .as_ref()
            .and_then(|p| p.verified_head_sha.as_deref())
        {
            commits.push(head);
        }
        let request = UpstreamUpdate {
            request_id: &self.request_id,
            target: &self.target,
            metadata_id: metadata.as_deref().unwrap_or_default(),
            branch: &approved.branch,
            head: &approved.head,
            remote: &approved.remote,
            address_hash: address_hash.as_deref(),
            required_commits: commits,
        };
        let result = Box::pin(
            self.store
                .fast_forward_upstream(request, self.locale, active),
        )
        .await;
        let sync = match result {
            Ok(head) if head == approved.head => SubmitBranchSync::AlreadyUpToDate {
                branch: approved.branch,
                head,
            },
            Ok(head) => SubmitBranchSync::FastForwarded {
                branch: approved.branch,
                head,
            },
            Err(reason) => SubmitBranchSync::Skipped {
                reason: redact_sensitive_cli_output(&reason),
            },
        };
        if let Ok(mut state) = self.run_state.lock() {
            push_timeline_step(&mut state.timeline, "done", sync_note(self.locale, &sync));
            if let Some(cleanup) = &mut state.submit_ledger.cleanup {
                cleanup.sync = Some(sync);
            }
        }
    }
}

fn sync_note(locale: LanguageKind, sync: &SubmitBranchSync) -> String {
    match sync {
        SubmitBranchSync::AlreadyUpToDate { branch, .. } => copy::current(locale, branch),
        SubmitBranchSync::FastForwarded { branch, head } => {
            copy::updated(locale, branch, head.get(..10).unwrap_or(head))
        }
        SubmitBranchSync::Skipped { reason } => copy::skipped(locale, reason),
    }
}

pub(super) fn cleanup_note(locale: LanguageKind, cleanup: &SubmitCleanupRecord) -> Option<String> {
    if !cleanup.retained_paths.is_empty() {
        let mut lines = vec![copy::retained(locale, cleanup.retained_paths.len())];
        for entry in &cleanup.retained_paths {
            lines.push(format!(
                "{}: {}",
                entry.path,
                redact_sensitive_cli_output(&entry.reason)
            ));
        }
        Some(lines.join("\n"))
    } else {
        cleanup.sync.as_ref().map(|sync| sync_note(locale, sync))
    }
}
