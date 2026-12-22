//! A cleanup grant belongs to one run and one set of submitted commits. It is not a
//! general-purpose pull permission and is never reconstructed from a checkpoint.
use super::context::{ActionToolContext, push_timeline_step};
use crate::{
    actions::{
        cli_env::redact_sensitive_cli_output,
        message_user::{MessageBlock, MessageCalloutTone},
        session_store::{SubmitBranchSync, SubmitCleanupRecord, SubmitSessionLedger},
        types::{ActionPhase, MessageTone, MessageUserCard, StoredActionSession},
    },
    i18n::{LanguageKind, actions::submit as copy},
    repository::local_git::{FastForwardError, UpstreamUpdate},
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
        !ledger.requires_promotion()
            || ledger
                .recorded_promotion()
                .is_some_and(|p| p.source_branch == self.branch)
    }
}

impl ActionToolContext {
    // This is a conservative fallback for a crash, never a persisted grant. Keep
    // the live ledger unchanged so the final approval check still compares it.
    async fn checkpoint_branch_update(&self, target_head: String) -> Result<(), String> {
        let failed = || crate::i18n::actions::checkpoint_save_failed(self.locale).to_owned();
        let mut session = self
            .run_state
            .lock()
            .map_err(|_| failed())?
            .to_stored_session(&self.persist_meta());
        session.begin_phase(ActionPhase::SubmitCleanup)?;
        session.message = None;
        session.card = None;
        session.summary = copy::unverified(self.locale).into();
        let cleanup = session.submit_ledger.cleanup.as_mut().ok_or_else(failed)?;
        if let Some(backup) = backup_note(self.locale, cleanup) {
            session.summary.push('\n');
            session.summary.push_str(&backup);
        }
        cleanup.sync = Some(SubmitBranchSync::Unverified {
            request_id: self.request_id.clone(),
            target_head,
            reason: None,
        });
        self.coordinator
            .persist_session(&self.storage_dir, &session)
            .await
            .map_err(|_| failed())
    }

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
            if !state.may_finish_update()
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
            !self
                .coordinator
                .request_cancelled(&self.run_id, &self.request_id)
                && self
                    .run_state
                    .lock()
                    .is_ok_and(|state| state.may_finish_update() && state.submit_ledger == ledger)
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
        let result = Box::pin(self.store.fast_forward_upstream(
            request,
            self.locale,
            active,
            |target| self.checkpoint_branch_update(target),
        ))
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
            Err(FastForwardError::Skipped(reason)) => SubmitBranchSync::Skipped {
                reason: redact_sensitive_cli_output(&reason),
            },
            Err(FastForwardError::Failed(reason)) => SubmitBranchSync::Failed {
                reason: redact_sensitive_cli_output(&reason),
            },
            Err(FastForwardError::Unverified { target, reason }) => SubmitBranchSync::Unverified {
                request_id: self.request_id.clone(),
                target_head: target,
                reason: Some(redact_sensitive_cli_output(&reason)),
            },
        };
        if let Ok(mut state) = self.run_state.lock() {
            let step =
                if sync.needs_verification() || matches!(sync, SubmitBranchSync::Failed { .. }) {
                    "failed"
                } else {
                    "done"
                };
            push_timeline_step(&mut state.timeline, step, sync_note(self.locale, &sync));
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
        SubmitBranchSync::Failed { reason } => copy::failed(locale, reason),
        SubmitBranchSync::Unverified {
            reason: Some(reason),
            ..
        }
        | SubmitBranchSync::LegacySkipped { reason } => {
            format!("{} {reason}", copy::unverified(locale))
        }
        SubmitBranchSync::Unverified { reason: None, .. } => copy::unverified(locale).into(),
    }
}

/// The same host-owned result is shown after Pi settlement and model-free cleanup.
pub(super) fn apply_sync_notice(session: &mut StoredActionSession, body: &mut String) {
    let Some(sync) = session
        .submit_ledger
        .cleanup
        .as_ref()
        .and_then(|c| c.sync.as_ref())
    else {
        return;
    };
    let note = sync_note(session.locale, sync);
    let warning = sync.is_warning();
    if warning {
        let title = copy::check_branch(session.locale);
        let card = session.card.get_or_insert_with(|| MessageUserCard {
            title: title.into(),
            subtitle: None,
            tone: None,
            blocks: None,
            links: None,
        });
        if card.tone != Some(MessageTone::Error) {
            card.tone = Some(MessageTone::Warning);
        }
        if sync.needs_verification() {
            card.title = title.into();
        }
    }
    prepend_cleanup_notice(session, body, note, warning);
}

pub(super) fn prepend_cleanup_notice(
    session: &mut StoredActionSession,
    body: &mut String,
    note: String,
    warning: bool,
) {
    *body = format!("{note}\n{body}");
    if let Some(card) = &mut session.card {
        if let Some(blocks) = card.blocks.as_mut().filter(|blocks| !blocks.is_empty()) {
            blocks.insert(
                0,
                MessageBlock::Callout {
                    title: None,
                    tone: Some(if warning {
                        MessageCalloutTone::Warning
                    } else {
                        MessageCalloutTone::Success
                    }),
                    content: note,
                },
            );
        } else if let Some(original) = &mut card.subtitle {
            *original = format!("{note}\n{original}");
        }
    }
}

/// Do not trust a model's cleanup promises. Only a host receipt can name a verified target.
pub(super) fn retained_title(locale: LanguageKind, cleanup: &SubmitCleanupRecord) -> String {
    match &cleanup.verified_promotion_target {
        Some(branch) => copy::promoted_with_local_changes(locale, branch),
        None => copy::retained_title(locale).into(),
    }
}

pub(super) fn backup_note(locale: LanguageKind, cleanup: &SubmitCleanupRecord) -> Option<String> {
    cleanup.backup_dir.as_deref().map(|path| {
        crate::i18n::actions::submit_cleanup_backup(locale, cleanup.cleaned_paths.len(), path)
    })
}

pub(super) fn retained_note(locale: LanguageKind, cleanup: &SubmitCleanupRecord) -> Option<String> {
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
        None
    }
}
