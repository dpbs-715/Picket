mod cleanup;
mod local_cleanup;
mod resume;
mod temporary_outputs;

use super::*;
use crate::{
    actions::{
        coordinator::{
            tools_finalize_submit::finalize_submit_cleanup,
            tools_submit::{handle_cleanup_submit_duplicates, handle_manage_submit_worktree},
        },
        session_store::{self, SubmitBranchSync, SubmitPromotionCheckpoint},
        submit_cleanup::{CleanupEvidence, cleanup_verified_submit_duplicates},
        submit_tests::{git, setup_repo_with_bare_remote},
    },
    i18n::LanguageKind,
    repository::types::CommitSelection,
    skills::RuntimeSkillSnapshot,
};
use serde_json::{Value, json};
use std::{fs, sync::Arc};

const PATH: &str = "auth.ts";
const FIRST: &str = "// first\nexport const auth = 1;\n";
const SECOND: &str = "export const auth = 1;\n// second\n";
const COMBINED: &str = "// first\nexport const auth = 1;\n// second\n";

async fn split_submission() -> (tempfile::TempDir, ActionToolContext, String) {
    prepare_submission(false).await
}

async fn prepare_submission(maven: bool) -> (tempfile::TempDir, ActionToolContext, String) {
    prepare_submission_on("main", "origin/main", maven).await
}

async fn prepare_submission_on(
    branch: &str,
    base: &str,
    maven: bool,
) -> (tempfile::TempDir, ActionToolContext, String) {
    let (dir, bare, root) = setup_repo_with_bare_remote();
    let root = root.canonicalize().unwrap();
    if branch != "main" {
        git(&root, &["switch", "-c", branch]);
        git(&root, &["push", "-u", "origin", branch]);
    }
    if maven {
        fs::create_dir(root.join("api")).unwrap();
        fs::write(root.join("api/pom.xml"), "<project/>\n").unwrap();
        fs::write(
            root.join(".gitignore"),
            "target/\n.flattened-pom.xml\n.env\n*.log\n*.report\n",
        )
        .unwrap();
        git(&root, &["add", "--", "api/pom.xml", ".gitignore"]);
        git(&root, &["commit", "-m", "Add a Maven module"]);
        git(&root, &["push", "origin", branch]);
    }
    fs::write(root.join(PATH), COMBINED).unwrap();
    fs::write(root.join("keep.env"), "staged\n").unwrap();
    git(&root, &["add", "--", "keep.env"]);
    fs::write(root.join("keep.env"), "local draft\n").unwrap();
    let store = RepositoryStore::default();
    let snapshot = store.open(&root).await.unwrap();
    let tree = &snapshot.worktrees[0];
    let target = ReadTarget {
        repository_id: tree.repository_id.clone(),
        worktree_id: tree.worktree_id.clone(),
        session_id: "split".into(),
        scope_version: tree.status_version.clone(),
    };
    let snapshot = store
        .set_local_keep(&target, &["keep.env".into()], true, LanguageKind::En)
        .await
        .unwrap();
    let tree = &snapshot.worktrees[0];
    let file = tree.files.iter().find(|f| f.path == PATH).unwrap();
    let selections = vec![CommitSelection {
        file_id: file.id.clone(),
        commit_token: file.commit_token.clone(),
    }];
    let scope = store
        .extract_cpush_scope(&target, &selections, LanguageKind::En)
        .await
        .unwrap();
    let ctx = ActionToolContext {
        coordinator: CustomActionCoordinator::default(),
        store,
        profile: ActionProfileKind::CustomAction.profile(),
        emit: Arc::new(|_, _, _, _| {}),
        raw_emit: Arc::new(|_| {}),
        run_state: Arc::new(Mutex::new(ActionRunState {
            branch: scope.branch,
            initial_head: scope.initial_head,
            frozen_files: scope.files,
            git_metadata_id: tree.git_metadata_id.clone(),
            ..Default::default()
        })),
        grants: Default::default(),
        skills: Arc::new(RuntimeSkillSnapshot::load_from_data_dir(dir.path())),
        root: root.clone(),
        storage_dir: dir.path().join("data"),
        bundled_node_path: Default::default(),
        remotes: Vec::new(),
        frozen_selections: selections,
        live_changes: tree.files.clone(),
        local_keep_paths: ["keep.env".into()].into(),
        target,
        request_id: "split-run".into(),
        run_id: "split-run".into(),
        action_id: "submit".into(),
        action_label: "Submit".into(),
        expected_hash: String::new(),
        locale: LanguageKind::En,
        commit_language: LanguageKind::En,
    };
    // Older runs captured a temporarily staged slice. Preserve that historical
    // receipt in the cleanup fixture without authorizing such a transfer today.
    fs::write(root.join(PATH), FIRST).unwrap();
    git(&root, &["add", "--", PATH]);
    fs::write(root.join(PATH), COMBINED).unwrap();
    let (mode, oid, digest) =
        crate::actions::submit_worktree::inspect_index_stage_entry(&root, PATH)
            .await
            .unwrap()
            .unwrap();
    git(&root, &["restore", "--staged", "--", PATH]);
    for (id, slice) in [("first", FIRST), ("second", SECOND)] {
        let args = json!({
            "op": "create", "groupId": id, "branch": id,
            "baseRef": base, "fileIds": ["@1"]
        });
        let create = handle_manage_submit_worktree(&ctx, &args, "create".into()).await;
        assert!(create.ok, "{}", create.content);
        let info: Value = serde_json::from_str(&create.content).unwrap();
        if id == "first" {
            let mut state = ctx.run_state.lock().unwrap();
            let legacy = &mut state.submit_ledger.groups[0].preflight_snapshots[0];
            assert_ne!(legacy.index_oid.as_ref(), Some(&oid));
            legacy.index_mode = Some(mode.clone());
            legacy.index_oid = Some(oid.clone());
            legacy.index_sha256 = Some(digest.clone());
        }
        fs::write(
            Path::new(info["worktreePath"].as_str().unwrap()).join(PATH),
            slice,
        )
        .unwrap();
        let commit = handle_manage_submit_worktree(
            &ctx,
            &json!({"op":"commit", "groupId":id, "message":id, "push":true}),
            "commit".into(),
        )
        .await;
        assert!(commit.ok, "{}", commit.content);
    }
    let peer = dir.path().join("peer");
    git(
        &root,
        &[
            "clone",
            "--branch",
            branch,
            bare.to_str().unwrap(),
            peer.to_str().unwrap(),
        ],
    );
    for name in ["origin/first", "origin/second"] {
        git(&peer, &["merge", "--no-ff", "-m", "Merge topic", name]);
    }
    let merged = git(&peer, &["rev-parse", "HEAD"]);
    git(
        &peer,
        &[
            "push",
            "origin",
            branch,
            &format!("{branch}:refs/heads/test"),
        ],
    );
    {
        let mut state = ctx.run_state.lock().unwrap();
        let ledger = &mut state.submit_ledger;
        ledger.first_target = Some(branch.into());
        ledger.final_target = Some("test".into());
        ledger.workflow_kind = "submitPromote".into();
        for group in &mut ledger.groups {
            group.issue_closed = true;
            group.pr_state = Some("merged".into());
            group.pr_url = Some(format!("https://example.test/merge/{}", group.group_id));
        }
        ledger.promotion = Some(SubmitPromotionCheckpoint {
            source_branch: branch.into(),
            target_branch: "test".into(),
            pr_url: None,
            pr_number: Some("3".into()),
            pr_state: Some("merged".into()),
            verified_head_sha: Some(merged.clone()),
        });
    }
    (dir, ctx, merged)
}

async fn fast_forward(ctx: &ActionToolContext) -> crate::pi_runtime::PiToolExecutionResult {
    local_cleanup::agent_git(ctx, &["merge", "--ff-only", "refs/remotes/origin/main"]).await
}

fn completed() -> Result<PiTaskOutcome, AppError> {
    Ok(PiTaskOutcome::CustomActionCompleted {
        summary: "MRs merged".into(),
        links: vec![],
    })
}

#[tokio::test]
async fn submit_cleanup_reconciles_both_slices_once_then_fast_forwards_with_local_keep() {
    let (_dir, ctx, merged) = split_submission().await;
    let root = &ctx.root;
    let old = git(root, &["rev-parse", "HEAD"]);
    let subset = handle_cleanup_submit_duplicates(
        &ctx,
        "subset",
        &json!({"groupIds":["second"]}),
        "subset".into(),
    )
    .await;
    assert!(subset.is_error && subset.content.contains("all contributing groups"));
    let reply = finalize_submit_cleanup(&ctx, "finish", "Finish".into()).await;
    let body: Value = serde_json::from_str(&reply.content).unwrap();
    assert_eq!(body["local"]["cleanedPaths"], json!([PATH]), "{body}");
    assert_eq!(body["local"]["retainedPaths"], json!([]));
    let backup = Path::new(body["local"]["backupDir"].as_str().unwrap());
    let manifest: Value =
        serde_json::from_slice(&fs::read(backup.join("manifest.json")).unwrap()).unwrap();
    assert_eq!(manifest["entries"].as_array().unwrap().len(), 1);
    assert_eq!(
        manifest["entries"][0]["indexOid"],
        git(root, &["rev-parse", "HEAD:auth.ts"])
    );
    assert_eq!(
        fs::read_to_string(backup.join("worktree/entry-0000.file")).unwrap(),
        COMBINED
    );
    assert_eq!(git(root, &["rev-parse", "HEAD"]), old);
    assert!(fast_forward(&ctx).await.ok);
    let done = ctx.settle(completed()).await.unwrap();
    assert!(
        done.session.summary.contains("Fast-forwarded main"),
        "{}",
        done.session.summary
    );
    assert_eq!(git(root, &["rev-parse", "HEAD"]), merged);
    assert_eq!(git(root, &["rev-parse", "@{u}"]), merged);
    assert_eq!(fs::read_to_string(root.join(PATH)).unwrap(), COMBINED);
    assert_eq!(git(root, &["status", "--porcelain"]), "MM keep.env");
    assert_eq!(git(root, &["show", ":keep.env"]), "staged");
    assert_eq!(
        fs::read_to_string(root.join("keep.env")).unwrap(),
        "local draft\n"
    );
    assert!(
        matches!(ctx.stored().unwrap().submit_ledger.cleanup.unwrap().sync, Some(SubmitBranchSync::FastForwarded { head, .. }) if head == merged)
    );
    assert!(ctx.run_state.lock().unwrap().pending_upstream.is_none());
    let saved = fs::read(ctx.storage_dir.join("action-sessions.json")).unwrap();
    ctx.persist_progress("Late progress".into()).await;
    assert!(ctx.checkpoint().await.is_err());
    assert_eq!(
        ctx.settle(Ok(PiTaskOutcome::Cancelled))
            .await
            .unwrap()
            .session,
        done.session
    );
    assert_eq!(
        fs::read(ctx.storage_dir.join("action-sessions.json")).unwrap(),
        saved
    );
}

#[tokio::test]
async fn cleanup_reconstructs_split_receipts_only_for_verified_worktrees() {
    for wrong_source in [false, true] {
        let (_dir, mut ctx, _) = split_submission().await;
        let original = ctx.stored().unwrap();
        for (index, group) in original.submit_ledger.groups.iter().enumerate() {
            let mut receipt = original.clone();
            receipt.run_id = format!("earlier-{index}");
            receipt.submit_ledger.groups = vec![group.clone()];
            receipt.submit_ledger.groups[0].group_id = "group-1".into();
            receipt
                .commits
                .retain(|c| Some(&c.branch) == group.branch.as_ref());
            if wrong_source && index == 1 {
                receipt.git_metadata_id = Some("other checkout".into());
            }
            session_store::upsert_session(&ctx.storage_dir, receipt).unwrap();
        }
        // A later retry can be on a newer original HEAD with unchanged selected blobs.
        fs::write(ctx.root.join("billing.ts"), "unrelated update\n").unwrap();
        git(
            &ctx.root,
            &[
                "commit",
                "--only",
                "-m",
                "Advance checkout",
                "--",
                "billing.ts",
            ],
        );
        ctx.run_id = "cleanup-retry".into();
        ctx.request_id.clone_from(&ctx.run_id);
        {
            let mut state = ctx.run_state.lock().unwrap();
            state.commits.clear();
            state.initial_head = Some(git(&ctx.root, &["rev-parse", "HEAD"]));
            state.submit_ledger.original_branch = None;
            state.submit_ledger.original_head = None;
            for group in &mut state.submit_ledger.groups {
                group.worktree_path = None;
                group.preflight_snapshots.clear();
                group.transferred_paths.clear();
            }
        }
        // Do not let the pre-test checkpoint supply the missing evidence.
        let mut previous = original.clone();
        previous.submit_ledger.groups.clear();
        session_store::upsert_session(&ctx.storage_dir, previous).unwrap();
        let reply = finalize_submit_cleanup(&ctx, "finish", "Finish".into()).await;
        let body: Value = serde_json::from_str(&reply.content).unwrap();
        if wrong_source {
            assert_eq!(body["available"], false);
            assert!(
                body["reason"].as_str().unwrap().contains("second"),
                "{body}"
            );
            assert_eq!(fs::read_to_string(ctx.root.join(PATH)).unwrap(), COMBINED);
            assert!(!git(&ctx.root, &["ls-remote", "origin", "refs/heads/first"]).is_empty());
            assert!(
                ctx.stored()
                    .unwrap()
                    .submit_ledger
                    .groups
                    .iter()
                    .all(|g| g.worktree_path.is_none())
            );
        } else {
            assert_eq!(body["local"]["cleanedPaths"], json!([PATH]), "{body}");
            let saved = ctx.stored().unwrap();
            assert!(
                saved
                    .submit_ledger
                    .groups
                    .iter()
                    .all(|g| !g.preflight_snapshots.is_empty() && g.transferred_paths.is_empty())
            );
            assert_eq!(saved.submit_ledger.pending_local_cleanup.len(), 2);
            assert_eq!(git(&ctx.root, &["show", ":keep.env"]), "staged");
        }
    }
}

#[tokio::test]
async fn promotion_checks_both_branches_in_one_remote_lookup_and_one_fetch() {
    use std::os::unix::fs::PermissionsExt;
    let (dir, ctx, merged) = split_submission().await;
    let helper = dir.path().join("count-reads");
    let counter = dir.path().join("reads");
    fs::write(&helper, "#!/bin/sh\necho read >> \"$(dirname \"$0\")/reads\"\nexec /usr/bin/git upload-pack \"$@\"\n").unwrap();
    fs::set_permissions(&helper, fs::Permissions::from_mode(0o755)).unwrap();
    git(
        &ctx.root,
        &[
            "config",
            "remote.origin.uploadpack",
            helper.to_str().unwrap(),
        ],
    );
    let ledger = ctx.stored().unwrap().submit_ledger;
    for expected in [2, 3] {
        crate::actions::coordinator::tools_finalize_submit::verify_promotion(&ctx, &ledger)
            .await
            .unwrap();
        assert_eq!(
            fs::read_to_string(&counter).unwrap().lines().count(),
            expected
        );
        for branch in ["origin/main", "origin/test"] {
            assert_eq!(git(&ctx.root, &["rev-parse", branch]), merged);
        }
    }
}

#[tokio::test]
async fn promotion_waits_for_both_live_targets_without_prompting() {
    let (dir, ctx, _) = split_submission().await;
    let original = git(&ctx.root, &["rev-parse", "HEAD"]);
    let ledger = ctx.stored().unwrap().submit_ledger;
    // Even when the model used the generic submit kind, finalTarget pins the workflow.
    for stage in [
        "missing plan",
        "no promotion",
        "open",
        "wrong target",
        "wrong receipt",
        "stale first",
        "stale final",
    ] {
        let mut candidate = ledger.clone();
        candidate.workflow_kind = "submit".into();
        match stage {
            "missing plan" => {
                candidate.first_target = None;
                candidate.final_target = None;
                candidate.promotion = None;
            }
            "no promotion" => candidate.promotion = None,
            "open" => candidate.promotion.as_mut().unwrap().pr_state = Some("open".into()),
            "wrong target" => candidate.promotion.as_mut().unwrap().target_branch = "other".into(),
            "wrong receipt" => candidate.groups[0].verified_head_sha = Some(original.clone()),
            _ => {
                let branch = if stage == "stale first" {
                    "main"
                } else {
                    "test"
                };
                git(
                    &dir.path().join("remote.git"),
                    &["update-ref", &format!("refs/heads/{branch}"), &original],
                );
            }
        }
        ctx.run_state.lock().unwrap().submit_ledger = candidate;
        let reply =
            handle_cleanup_submit_duplicates(&ctx, "clean", &json!({}), "cleanup".into()).await;
        assert!(reply.is_error, "{stage}: {}", reply.content);
        assert!(!ctx.root.join(".git/submit-backup").exists());
        assert!(ctx.stored().unwrap().submit_ledger.cleanup.is_none());
        assert_eq!(fs::read_to_string(ctx.root.join(PATH)).unwrap(), COMBINED);
        if stage == "stale first" {
            git(
                &dir.path().join("remote.git"),
                &["update-ref", "refs/heads/main", "refs/heads/test"],
            );
        }
    }
}

#[tokio::test]
async fn promotion_retained_card_reports_the_verified_target_not_model_claims() {
    let (_dir, ctx, _) = split_submission().await;
    fs::write(ctx.root.join(PATH), "new draft\n").unwrap();
    let result =
        handle_cleanup_submit_duplicates(&ctx, "clean", &json!({}), "cleanup".into()).await;
    assert!(result.ok, "{}", result.content);
    let done = ctx
        .settle(Ok(PiTaskOutcome::CustomActionCompleted {
            summary: "Everything was cleaned".into(),
            links: vec![],
        }))
        .await
        .unwrap();
    let message = done.session.message.unwrap();
    assert!(message.title.contains("test"), "{}", message.title);
    assert!(done.session.summary.contains("test"));
    assert!(!done.session.summary.contains("Everything was cleaned"));
    assert!(message.description.contains(PATH));
    assert_eq!(message.card.unwrap().tone, Some(MessageTone::Warning));
    assert_eq!(
        fs::read_to_string(ctx.root.join(PATH)).unwrap(),
        "new draft\n"
    );
}

#[tokio::test]
async fn submit_cleanup_protects_later_staging_and_reports_the_real_retained_path() {
    let (_dir, ctx, _) = split_submission().await;
    let head = git(&ctx.root, &["rev-parse", "HEAD"]);
    git(&ctx.root, &["add", "--", PATH]);
    let result =
        handle_cleanup_submit_duplicates(&ctx, "clean", &json!({}), "cleanup".into()).await;
    let body: Value = serde_json::from_str(&result.content).unwrap();
    assert_eq!(body["retainedPaths"][0]["path"], PATH, "{body}");
    assert!(body["backupDir"].is_null());
    ctx.run_state.lock().unwrap().published_card = Some(MessageUserCard {
        title: "All clean".into(),
        subtitle: Some("Just pull".into()),
        tone: Some(MessageTone::Success),
        blocks: None,
        links: None,
    });
    let done = ctx.settle(completed()).await.unwrap();
    let message = done.session.message.unwrap();
    assert!(message.description.contains(PATH));
    assert!(!message.description.contains("Just pull"));
    assert_eq!(message.card.unwrap().tone, Some(MessageTone::Warning));
    assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), head);
    assert_eq!(git(&ctx.root, &["show", ":auth.ts"]), COMBINED.trim());
}

#[tokio::test]
async fn submit_cleanup_requires_every_shared_contribution_and_exact_live_coverage() {
    let (dir, ctx, merged) = split_submission().await;
    let mut groups = ctx.stored().unwrap().submit_ledger.groups;
    groups.reverse();
    let evidence = CleanupEvidence {
        unchanged_unstaged: [PATH.into()].into(),
        ..Default::default()
    };
    let base = git(&ctx.root, &["rev-parse", "HEAD"]);
    let verify = || {
        cleanup_verified_submit_duplicates(
            &ctx.root,
            "main",
            &base,
            &groups,
            Some("main"),
            &evidence,
        )
    };
    let bare = dir.path().join("remote.git");
    let second = groups[0].verified_head_sha.as_deref().unwrap();
    git(&bare, &["update-ref", "refs/heads/main", second]);
    let missing = verify().await.unwrap();
    assert!(missing.cleaned_paths.is_empty() && missing.backup_dir.is_none());
    assert!(
        missing.retained_paths[0]
            .reason
            .contains("every contribution")
    );
    git(&bare, &["update-ref", "refs/heads/main", &merged]);
    fs::write(ctx.root.join(PATH), "a later edit\n").unwrap();
    let later = verify().await.unwrap();
    assert!(later.cleaned_paths.is_empty() && later.backup_dir.is_none());
    assert_eq!(
        fs::read_to_string(ctx.root.join(PATH)).unwrap(),
        "a later edit\n"
    );
    fs::write(ctx.root.join(PATH), COMBINED).unwrap();
    let peer = dir.path().join("peer");
    fs::write(peer.join(PATH), "changed upstream\n").unwrap();
    git(&peer, &["commit", "-am", "change after merge"]);
    git(&peer, &["push", "origin", "main"]);
    let changed = verify().await.unwrap();
    assert!(changed.cleaned_paths.is_empty() && changed.backup_dir.is_none());
    assert!(
        changed.retained_paths[0]
            .reason
            .contains("merged file differs")
    );
    assert_eq!(fs::read_to_string(ctx.root.join(PATH)).unwrap(), COMBINED);
}

#[tokio::test]
async fn submit_cleanup_cancelled_before_settlement_never_advances_the_branch() {
    let (_dir, ctx, _) = split_submission().await;
    let old = git(&ctx.root, &["rev-parse", "HEAD"]);
    let reply = handle_cleanup_submit_duplicates(&ctx, "clean", &json!({}), "cleanup".into()).await;
    assert!(reply.ok && ctx.run_state.lock().unwrap().pending_upstream.is_some());
    let done = ctx.settle(Ok(PiTaskOutcome::Cancelled)).await.unwrap();
    assert_eq!(done.session.status, ActionSessionStatus::Cancelled);
    assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), old);
    let late = ctx.settle(completed()).await.unwrap();
    assert_eq!(
        late.session, done.session,
        "a late success must not reopen a cancelled run"
    );
    assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), old);
    assert_eq!(
        session_store::load_all_sessions(&ctx.storage_dir)[0].status,
        ActionSessionStatus::Cancelled
    );
}

#[tokio::test]
async fn a_cancel_requested_before_a_late_model_success_wins_without_a_branch_update() {
    let (_dir, ctx, _) = split_submission().await;
    let old = git(&ctx.root, &["rev-parse", "HEAD"]);
    let reply = handle_cleanup_submit_duplicates(&ctx, "clean", &json!({}), "cleanup".into()).await;
    assert!(reply.ok && ctx.run_state.lock().unwrap().pending_upstream.is_some());
    let supervisor = crate::pi_runtime::PiSupervisor::default();
    let _active =
        ctx.coordinator
            .register_active_pi_request(&supervisor, &ctx.run_id, &ctx.request_id);
    ctx.coordinator
        .cancel_pi_request(&supervisor, &ctx.run_id)
        .unwrap();
    let stopped = ctx.settle(completed()).await.unwrap();
    assert_eq!(stopped.session.status, ActionSessionStatus::Cancelled);
    assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), old);
    assert!(ctx.run_state.lock().unwrap().pending_upstream.is_none());
}

#[tokio::test]
async fn submit_cleanup_does_not_follow_a_retargeted_remote() {
    let (dir, ctx, _) = split_submission().await;
    let old = git(&ctx.root, &["rev-parse", "HEAD"]);
    let result =
        handle_cleanup_submit_duplicates(&ctx, "clean", &json!({}), "cleanup".into()).await;
    assert!(result.ok);
    // Even a replacement with identical history is not the remote approved for cleanup.
    let replacement = dir.path().join("peer");
    git(
        &ctx.root,
        &["remote", "set-url", "origin", replacement.to_str().unwrap()],
    );
    let rejected = fast_forward(&ctx).await;
    assert!(rejected.is_error && rejected.content.contains("no matching upstream"));
    let done = ctx.settle(completed()).await.unwrap();
    assert!(
        done.session.summary.contains("no matching upstream"),
        "{}",
        done.session.summary
    );
    assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), old);
}

#[tokio::test]
async fn submit_cleanup_rejects_an_explicit_refusal_without_writing() {
    let (_dir, ctx, _) = split_submission().await;
    let before = fs::read(ctx.root.join(PATH)).unwrap();
    let result = handle_cleanup_submit_duplicates(
        &ctx,
        "refusal",
        &json!({"userConfirmed":false}),
        "Cleanup".into(),
    )
    .await;
    assert!(result.is_error);
    assert_eq!(fs::read(ctx.root.join(PATH)).unwrap(), before);
}

#[tokio::test]
async fn fast_forward_readback_failure_is_not_a_skip() {
    let (_dir, ctx, merged) = split_submission().await;
    let old = git(&ctx.root, &["rev-parse", "HEAD"]);
    let reply = handle_cleanup_submit_duplicates(&ctx, "clean", &json!({}), "cleanup".into()).await;
    assert!(reply.ok);
    let sync = crate::repository::local_git::AFTER_FAST_FORWARD
        .scope(
            Box::new(|| Err("simulated readback failure".into())),
            fast_forward(&ctx),
        )
        .await;
    assert!(sync.is_error && sync.content.contains("unverified"));
    assert!(fast_forward(&ctx).await.is_error);
    let done = ctx.settle(completed()).await.unwrap();
    assert_ne!(old, merged);
    assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), merged);
    let stored = session_store::load_all_sessions(&ctx.storage_dir).remove(0);
    let sync = stored
        .submit_ledger
        .cleanup
        .as_ref()
        .unwrap()
        .sync
        .as_ref()
        .unwrap();
    assert!(
        matches!(sync, SubmitBranchSync::Unverified { request_id, target_head, reason: Some(reason) }
        if request_id == &ctx.request_id && target_head == &merged && reason == "simulated readback failure")
    );
    assert!(done.session.summary.contains("could not be verified"));
    assert_eq!(done.session.timeline.last().unwrap().state, "failed");
    assert_eq!(
        done.session.message.unwrap().card.unwrap().tone,
        Some(MessageTone::Warning)
    );
    assert_eq!(git(&ctx.root, &["show", ":keep.env"]), "staged");
    assert_eq!(
        fs::read_to_string(ctx.root.join("keep.env")).unwrap(),
        "local draft\n"
    );
    let live = ctx.store.refresh(&ctx.target).await.unwrap();
    let (restored, warning) = CustomActionCoordinator::default()
        .restore_cpush(&ctx.storage_dir, &ctx.store, &[live])
        .await
        .unwrap();
    assert!(warning.is_none());
    assert!(
        restored[0]
            .summary
            .contains(&format!("main on restore: {:.10}", merged))
    );
    assert!(restored[0].summary.contains("could not be verified"));
    assert!(!restored[0].summary.contains("Fast-forwarded"));
    let mut manual = stored.clone();
    super::submit_recovery::finish_submit_cleanup(&mut manual, "Cleanup finished".into());
    assert!(manual.summary.contains("could not be verified"));
    assert_eq!(
        manual.message.unwrap().card.unwrap().tone,
        Some(MessageTone::Warning)
    );
}

#[tokio::test]
async fn fast_forward_after_failed_final_save_is_observed_but_never_replayed() {
    let (dir, ctx, merged) = split_submission().await;
    let old = git(&ctx.root, &["rev-parse", "HEAD"]);
    let reply = handle_cleanup_submit_duplicates(&ctx, "clean", &json!({}), "cleanup".into()).await;
    assert!(reply.ok);
    // Preserve the last durable file, then make the final session save fail.
    let before_save = dir.path().join("before-final-save");
    let storage = ctx.storage_dir.clone();
    let saved = before_save.clone();
    let sync = crate::repository::local_git::AFTER_FAST_FORWARD
        .scope(
            Box::new(move || {
                fs::rename(&storage, &saved).unwrap();
                fs::write(&storage, "blocked").unwrap();
                Ok(())
            }),
            fast_forward(&ctx),
        )
        .await;
    assert!(sync.is_checkpoint_failure());
    let done = ctx.settle(completed()).await.unwrap();
    assert!(done.session.summary.contains("Fast-forwarded main"));
    assert!(
        done.session
            .summary
            .contains("could not save the recovery record")
    );
    assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), merged);
    let reflog = git(&ctx.root, &["reflog", "show", "--format=%H", "main"]);
    let checkpoint = session_store::load_all_sessions(&before_save).remove(0);
    assert_eq!(checkpoint.initial_head.as_ref(), Some(&old));
    assert_eq!(checkpoint.branch, "main");
    let cleanup = checkpoint.submit_ledger.cleanup.as_ref().unwrap();
    assert_eq!(cleanup.cleaned_paths, [PATH]);
    assert!(
        matches!(&cleanup.sync, Some(SubmitBranchSync::Unverified { request_id, target_head, reason: None })
        if request_id == &ctx.request_id && target_head == &merged)
    );
    assert!(
        session_store::repositories_needing_recovery(&before_save)
            .await
            .unwrap()
            .contains(&ctx.target.repository_id)
    );
    ctx.finish_upstream_update().await;
    for _ in 0..2 {
        let live = ctx.store.refresh(&ctx.target).await.unwrap();
        let (sessions, warning) = CustomActionCoordinator::default()
            .restore_cpush(&before_save, &ctx.store, &[live])
            .await
            .unwrap();
        assert!(warning.is_none());
        let observed = &sessions[0];
        assert!(observed.summary.contains("could not be verified"));
        assert!(
            observed
                .summary
                .contains(&format!("main on restore: {:.10}", merged))
        );
        assert_eq!(observed.summary.matches("on restore").count(), 1);
        assert!(!observed.summary.contains("Fast-forwarded"));
        assert!(
            observed
                .summary
                .contains(cleanup.backup_dir.as_deref().unwrap())
        );
        let restored = session_store::load_all_sessions(&before_save).remove(0);
        assert_eq!(restored.submit_ledger.cleanup.as_ref(), Some(cleanup));
        assert!(
            super::submit_sync::ApprovedUpstream::capture(&ctx, &restored.submit_ledger)
                .await
                .is_none()
        );
    }
    assert_eq!(
        git(&ctx.root, &["reflog", "show", "--format=%H", "main"]),
        reflog
    );
    assert_eq!(git(&ctx.root, &["show", ":keep.env"]), "staged");
    assert_eq!(
        fs::read_to_string(ctx.root.join("keep.env")).unwrap(),
        "local draft\n"
    );
}

#[tokio::test]
async fn submit_cleanup_reports_a_draft_arriving_before_fast_forward() {
    let (_dir, ctx, _) = split_submission().await;
    let old = git(&ctx.root, &["rev-parse", "HEAD"]);
    let reply = handle_cleanup_submit_duplicates(&ctx, "clean", &json!({}), "cleanup".into()).await;
    assert!(reply.ok && ctx.run_state.lock().unwrap().pending_upstream.is_some());
    fs::write(ctx.root.join("new.txt"), "late draft").unwrap();
    let blocked = fast_forward(&ctx).await;
    assert!(blocked.is_error && blocked.content.contains("outside Local Keep"));
    let done = ctx.settle(completed()).await.unwrap();
    assert!(done.session.summary.contains("outside Local Keep"));
    assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), old);
    assert_eq!(
        fs::read_to_string(ctx.root.join("new.txt")).unwrap(),
        "late draft"
    );
    assert!(matches!(
        ctx.stored().unwrap().submit_ledger.cleanup.unwrap().sync,
        Some(SubmitBranchSync::Skipped { .. })
    ));
}
