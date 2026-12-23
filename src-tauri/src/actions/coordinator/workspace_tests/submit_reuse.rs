use super::*;
use crate::actions::{
    coordinator::tools_submit::handle_record_action_checkpoint,
    submit_tests::setup_repo_with_bare_remote,
};
use serde_json::Value;
use std::path::PathBuf;

pub(in crate::actions::coordinator) async fn select(ctx: &mut ActionToolContext, paths: &[&str]) {
    let snapshot = ctx.store.open(&ctx.root).await.unwrap();
    let tree = snapshot
        .worktrees
        .iter()
        .find(|tree| tree.worktree_id == snapshot.active_worktree_id)
        .unwrap();
    ctx.target.repository_id.clone_from(&tree.repository_id);
    ctx.target.worktree_id.clone_from(&tree.worktree_id);
    ctx.target.scope_version.clone_from(&tree.status_version);
    ctx.live_changes.clone_from(&tree.files);
    ctx.frozen_selections = paths
        .iter()
        .map(|path| {
            let file = tree.files.iter().find(|f| f.path == *path).unwrap();
            CommitSelection {
                file_id: file.id.clone(),
                commit_token: file.commit_token.clone(),
            }
        })
        .collect();
    let scope = ctx
        .store
        .extract_cpush_scope(&ctx.target, &ctx.frozen_selections, ctx.locale)
        .await
        .unwrap();
    ctx.run_state = Arc::new(Mutex::new(ActionRunState {
        git_metadata_id: tree.git_metadata_id.clone(),
        branch: scope.branch,
        initial_head: scope.initial_head,
        frozen_files: scope.files,
        ..Default::default()
    }));
}

async fn manage(ctx: &ActionToolContext, args: &Value) -> Value {
    let reply = handle_manage_submit_worktree(ctx, args, "Worktree".into()).await;
    assert!(reply.ok, "{}", reply.content);
    serde_json::from_str(&reply.content).unwrap()
}

#[tokio::test]
async fn promotion_transfers_the_authorized_readme_edit_but_not_a_follow_up_draft() {
    let (dir, _, root) = setup_repo_with_bare_remote();
    let mut ctx = file_and_shell::context_for(&root, dir.path().join("data")).await;
    let path = root.join("README.md");
    fs::write(&path, "# Page\nSee [menu](menu.sql).\n").unwrap();
    fs::write(root.join("menu.sql"), "not selected\n").unwrap();
    select(&mut ctx, &["README.md"]).await;
    let plan = json!({"workflowKind":"submitPromote", "firstTarget":"main", "finalTarget":"test"});
    assert!(
        handle_record_action_checkpoint(&ctx, &plan, "Plan".into())
            .await
            .ok
    );
    let result = handle_edit_repo_file(
        &ctx,
        "remove-link",
        &json!({
            "path":"README.md", "oldText":"See [menu](menu.sql).", "newText":"See the menu."
        }),
    )
    .await;
    assert!(result.ok, "{}", result.content);
    let expected = "# Page\nSee the menu.\n";
    let args = json!({"op":"create", "groupId":"g", "branch":"feature", "baseRef":"origin/main", "fileIds":["@1"]});
    let created = manage(&ctx, &args).await;
    let isolated = Path::new(created["worktreePath"].as_str().unwrap());
    assert_eq!(
        fs::read_to_string(isolated.join("README.md")).unwrap(),
        expected
    );
    assert!(!isolated.join("menu.sql").exists());
    let commit = manage(
        &ctx,
        &json!({"op":"commit", "groupId":"g", "message":"docs: remove stale link"}),
    )
    .await;
    assert_eq!(
        git(
            &root,
            &[
                "show",
                &format!("{}:README.md", commit["oid"].as_str().unwrap())
            ]
        ),
        expected.trim_end()
    );
    fs::write(&path, "later edit\n").unwrap();
    let later = json!({"op":"create", "groupId":"later", "branch":"later", "fileIds":["@1"]});
    assert!(
        handle_manage_submit_worktree(&ctx, &later, "Create".into())
            .await
            .is_error
    );
    assert!(git(&root, &["branch", "--list", "later"]).is_empty());
    assert_eq!(fs::read_to_string(&path).unwrap(), "later edit\n");
}

#[tokio::test]
async fn promotion_accepts_a_tracked_formatter_result_until_it_is_staged_or_changed() {
    let (dir, _, root) = setup_repo_with_bare_remote();
    let mut ctx = file_and_shell::context_for(&root, dir.path().join("data")).await;
    fs::write(root.join("auth.ts"), "selected\n").unwrap();
    select(&mut ctx, &["auth.ts"]).await;
    ctx.run_state.lock().unwrap().submit_ledger.final_target = Some("test".into());
    let bin = dir.path().join("bin");
    fs::create_dir(&bin).unwrap();
    fs::write(
        bin.join("pnpm"),
        "#!/bin/sh\nprintf 'formatted\\n' > auth.ts\n",
    )
    .unwrap();
    fs::set_permissions(bin.join("pnpm"), fs::Permissions::from_mode(0o755)).unwrap();
    ctx.coordinator.set_override_cli_dirs(Some(vec![bin]));
    let format = handle_run_repo_command(
        &ctx,
        "format",
        &json!({"command":"pnpm", "args":["format", "auth.ts"], "purpose":"format"}),
        "Format".into(),
    )
    .await;
    assert!(format.ok, "{}", format.content);
    let args = json!({"op":"create", "groupId":"g", "branch":"formatted", "baseRef":"origin/main", "fileIds":["@1"]});
    let created = manage(&ctx, &args).await;
    let isolated = Path::new(created["worktreePath"].as_str().unwrap());
    assert_eq!(
        fs::read_to_string(isolated.join("auth.ts")).unwrap(),
        "formatted\n"
    );
    git(&root, &["add", "--", "auth.ts"]);
    let later = json!({"op":"create", "groupId":"later", "branch":"later", "fileIds":["@1"]});
    assert!(
        handle_manage_submit_worktree(&ctx, &later, "Create".into())
            .await
            .is_error
    );
    assert_eq!(git(&root, &["show", ":auth.ts"]), "formatted");
    assert!(git(&root, &["branch", "--list", "later"]).is_empty());
}

#[tokio::test]
async fn promotion_does_not_transfer_a_later_draft_or_changed_index() {
    for (promotion, staged) in [(true, false), (true, true), (false, false), (false, true)] {
        let (dir, _, root) = setup_repo_with_bare_remote();
        let mut ctx = file_and_shell::context_for(&root, dir.path().join("data")).await;
        fs::write(root.join("auth.ts"), "selected\n").unwrap();
        if staged {
            git(&root, &["add", "--", "auth.ts"]);
        }
        select(&mut ctx, &["auth.ts"]).await;
        if promotion {
            ctx.run_state.lock().unwrap().submit_ledger.final_target = Some("test".into());
        }
        fs::write(root.join("auth.ts"), "later draft\n").unwrap();
        if staged {
            git(&root, &["add", "--", "auth.ts"]);
        }
        let args = json!({"op":"create", "groupId":"g", "branch":"feature", "baseRef":"origin/main", "fileIds":["@1"]});
        let result = handle_manage_submit_worktree(&ctx, &args, "Create".into()).await;
        assert!(result.is_error, "{}", result.content);
        assert!(git(&root, &["branch", "--list", "feature"]).is_empty());
        assert_eq!(
            fs::read_to_string(root.join("auth.ts")).unwrap(),
            "later draft\n"
        );
    }
}

#[tokio::test]
async fn promotion_same_position_insertions_require_a_real_order_decision() {
    for (answer, expected) in [
        ("target-first", "remote\nlocal\n"),
        ("selected-first", "local\nremote\n"),
        ("stop", ""),
        ("stale", ""),
    ] {
        let (dir, _, root) = setup_repo_with_bare_remote();
        let base = "header\n\nitems:\nold\n";
        fs::write(root.join("auth.ts"), base).unwrap();
        git(&root, &["commit", "-am", "Base"]);
        git(&root, &["switch", "-c", "target"]);
        fs::write(root.join("auth.ts"), base.replace("old", "remote\nold")).unwrap();
        git(&root, &["commit", "-am", "Remote insertion"]);
        git(&root, &["switch", "main"]);
        let draft = "header\nimport local\n\nitems:\nlocal\nold\n";
        fs::write(root.join("auth.ts"), draft).unwrap();
        let mut ctx = file_and_shell::context_for(&root, dir.path().join("data")).await;
        select(&mut ctx, &["auth.ts"]).await;
        ctx.run_state.lock().unwrap().submit_ledger.final_target = Some("test".into());
        let coordinator = ctx.coordinator.clone();
        let run_id = ctx.run_id.clone();
        let file = root.join("auth.ts");
        let prompted = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let observed = prompted.clone();
        ctx.emit = Arc::new(move |status, call, message, _| {
            if status != ActionSessionStatus::NeedsDecision {
                return;
            }
            assert!(!observed.swap(true, std::sync::atomic::Ordering::SeqCst));
            let question = message
                .unwrap()
                .questionnaire
                .unwrap()
                .questions
                .unwrap()
                .remove(0);
            assert!(question.question.contains("auth.ts"));
            assert_eq!(fs::read_to_string(&file).unwrap(), draft);
            if answer == "stale" {
                fs::write(&file, "later draft\n").unwrap();
            }
            coordinator
                .respond_question(&RespondActionQuestionRequest {
                    request_id: "answer".into(),
                    run_id: run_id.clone(),
                    call_id: call.unwrap(),
                    response: MessageUserResponse {
                        cancelled: false,
                        answers: vec![MessageUserAnswer {
                            question_index: 0,
                            question_id: question.id,
                            header: question.header,
                            selected_option_ids: vec![
                                if answer == "stale" {
                                    "target-first"
                                } else {
                                    answer
                                }
                                .into(),
                            ],
                            selected_labels: vec![],
                            custom_text: None,
                        }],
                        unanswered: vec![],
                        global_note: None,
                        dont_ask_again: None,
                    },
                    locale: LanguageKind::En,
                })
                .unwrap();
        });
        let result = handle_manage_submit_worktree(&ctx, &json!({"op":"create", "groupId":"g", "branch":"feature", "baseRef":"target", "fileIds":["@1"], "order":"target-first"}), "Create".into()).await;
        assert!(
            prompted.load(std::sync::atomic::Ordering::SeqCst),
            "{}",
            result.content
        );
        if expected.is_empty() {
            assert!(result.is_error);
            assert!(git(&root, &["branch", "--list", "feature"]).is_empty());
        } else {
            assert!(result.ok, "{}", result.content);
            let wt: Value = serde_json::from_str(&result.content).unwrap();
            let isolated = Path::new(wt["worktreePath"].as_str().unwrap());
            assert_eq!(
                fs::read_to_string(isolated.join("auth.ts")).unwrap(),
                draft.replace("local\nold", &format!("{expected}old"))
            );
        }
        assert_eq!(
            fs::read_to_string(root.join("auth.ts")).unwrap(),
            if answer == "stale" {
                "later draft\n"
            } else {
                draft
            }
        );
        assert_eq!(git(&root, &["show", ":auth.ts"]), base.trim());
    }
}

async fn review() -> (tempfile::TempDir, ActionToolContext, PathBuf, Value) {
    let (dir, _, root) = setup_repo_with_bare_remote();
    let mut ctx = file_and_shell::context_for(&root, dir.path().join("data")).await;
    fs::write(root.join("auth.ts"), "first submission\n").unwrap();
    select(&mut ctx, &["auth.ts"]).await;
    let created = manage(
        &ctx,
        &json!({"op":"create", "groupId":"g", "branch":"topic", "fileIds":["@1"]}),
    )
    .await;
    let path = PathBuf::from(created["worktreePath"].as_str().unwrap());
    let first = manage(
        &ctx,
        &json!({"op":"commit", "groupId":"g", "message":"feat: submit", "push":true}),
    )
    .await;
    assert_eq!(first["pushed"], true);

    // A changed selection starts a new run. Only the original run owns the worktree.
    ctx.run_id = "review".into();
    ctx.request_id.clone_from(&ctx.run_id);
    ctx.target.session_id = "review-session".into();
    fs::write(root.join("billing.ts"), "selected\n").unwrap();
    fs::write(root.join("partial.ts"), "selected slice\n").unwrap();
    git(&root, &["add", "--", "partial.ts"]);
    fs::write(root.join("partial.ts"), "local draft\n").unwrap();
    fs::write(root.join("unselected.ts"), "not selected\n").unwrap();
    select(&mut ctx, &["auth.ts", "billing.ts", "partial.ts"]).await;
    let checkpoint = handle_record_action_checkpoint(
        &ctx,
        &json!({"group":{
            "groupId":"g", "branch":"topic", "verifiedHeadSha":first["oid"], "prNumber":"23", "prState":"open"
        }}),
        "Checkpoint".into(),
    ).await;
    assert!(checkpoint.ok, "{}", checkpoint.content);
    let edited = handle_edit_repo_file(
        &ctx,
        "fix",
        &json!({
            "path":"billing.ts", "oldText":"selected", "newText":"review fix"
        }),
    )
    .await;
    assert!(edited.ok, "{}", edited.content);
    let args = json!({"op":"create", "reuseExistingBranch":true, "groupId":"g", "branch":"topic",
        "fileIds":["@2", "@3"], "expectedHeadSha":first["oid"]});
    (dir, ctx, path, args)
}

#[tokio::test]
async fn review_recovers_two_identical_untracked_copies_without_inheriting_old_files() {
    let (_dir, mut ctx, path, mut args) = review().await;
    let files = ["src/change.ts", "src/change.test.ts"];
    fs::create_dir(ctx.root.join("src")).unwrap();
    fs::create_dir(path.join("src")).unwrap();
    for file in files {
        fs::write(ctx.root.join(file), "before review\n").unwrap();
    }
    select(&mut ctx, &files).await;
    for file in files {
        let edited = handle_edit_repo_file(
            &ctx,
            file,
            &json!({
                "path":file, "oldText":"before review", "newText":"verified fix"
            }),
        )
        .await;
        assert!(edited.ok, "{}", edited.content);
        fs::copy(ctx.root.join(file), path.join(file)).unwrap();
    }
    let list = manage(&ctx, &json!({"op":"list"})).await;
    let entry = list
        .as_array()
        .unwrap()
        .iter()
        .find(|wt| wt["ownedByPicketSubmit"] == true)
        .unwrap();
    args["worktreePath"] = entry["path"].clone();
    args["fileIds"] = json!(["@1", "@2"]);
    let transfer = manage(&ctx, &args).await;
    assert_eq!(transfer["transferredPaths"], json!(files));
    let result = manage(
        &ctx,
        &json!({"op":"commit", "worktreePath":entry["path"], "message":"fix: review", "push":true}),
    )
    .await;
    assert_eq!(result["pushed"], true);
    assert_eq!(
        git(&path, &["diff", "--name-only", "HEAD^", "HEAD"]),
        "src/change.test.ts\nsrc/change.ts"
    );
    for file in files {
        assert_eq!(
            fs::read_to_string(ctx.root.join(file)).unwrap(),
            "verified fix\n"
        );
        assert_eq!(
            git(&path, &["show", &format!("HEAD:{file}")]),
            "verified fix"
        );
    }
}

#[tokio::test]
async fn review_reuses_owned_branch_with_fresh_scope_and_preserves_partial_draft() {
    let (dir, ctx, path, args) = review().await;
    let created = manage(&ctx, &args).await;
    assert_eq!(created["worktreePath"], path.to_str().unwrap());
    assert_eq!(created["baseSha"], args["expectedHeadSha"]);
    assert_eq!(
        created["transferredPaths"],
        json!(["billing.ts", "partial.ts"])
    );
    assert_eq!(
        fs::read_to_string(path.join("billing.ts")).unwrap(),
        "review fix\n"
    );
    assert_eq!(
        fs::read_to_string(path.join("partial.ts")).unwrap(),
        "selected slice\n"
    );
    let saved = find_session_by_run_id(
        &ctx.storage_dir,
        &ctx.target.repository_id,
        &ctx.target.worktree_id,
        &ctx.run_id,
    )
    .unwrap();
    let group = &saved.submit_ledger.groups[0];
    assert_eq!(group.pr_number.as_deref(), Some("23"));
    assert_eq!(group.preflight_snapshots.len(), 2);
    assert_eq!(group.transferred_paths, ["billing.ts", "partial.ts"]);
    ctx.run_state.lock().unwrap().submit_ledger = saved.submit_ledger;
    let commit = json!({"op":"commit", "groupId":"g", "message":"fix: review", "push":true});
    let result = manage(&ctx, &commit).await;
    assert_eq!(result["pushed"], true);
    assert_eq!(
        git(&path, &["diff", "--name-only", "HEAD^", "HEAD"]),
        "billing.ts\npartial.ts"
    );
    assert_eq!(git(&path, &["rev-parse", "HEAD^"]), args["expectedHeadSha"]);
    assert_eq!(
        git(&dir.path().join("remote.git"), &["rev-parse", "topic"]),
        result["oid"]
    );
    assert_eq!(git(&ctx.root, &["show", ":partial.ts"]), "selected slice");
    assert_eq!(
        fs::read_to_string(ctx.root.join("partial.ts")).unwrap(),
        "local draft\n"
    );
    assert_eq!(
        fs::read_to_string(ctx.root.join("unselected.ts")).unwrap(),
        "not selected\n"
    );
    assert!(
        !handle_manage_submit_worktree(&ctx, &commit, "Retry".into())
            .await
            .ok
    );
    assert_eq!(git(&path, &["rev-parse", "HEAD"]), result["oid"]);
}

#[tokio::test]
async fn review_reuse_checks_all_files_before_writing_and_accepts_only_exact_leftovers() {
    let (_dir, ctx, path, mut args) = review().await;
    let original = fs::read(path.join("billing.ts")).unwrap();
    args["worktreePath"] = json!(path);
    let reject = async |request: &Value| {
        let reply = handle_manage_submit_worktree(&ctx, request, "Worktree".into()).await;
        assert!(!reply.ok, "{}", reply.content);
        assert_eq!(fs::read(path.join("billing.ts")).unwrap(), original);
        assert!(
            ctx.run_state.lock().unwrap().submit_ledger.groups[0]
                .transferred_paths
                .is_empty()
        );
    };
    for (field, invalid) in [
        ("expectedHeadSha", json!("0".repeat(40))),
        ("groupId", json!("another")),
        ("worktreePath", json!(ctx.root)),
        ("fileIds", json!(["@2", "@4"])),
    ] {
        let mut bad = args.clone();
        bad[field] = invalid;
        reject(&bad).await;
    }
    fs::write(ctx.root.join("billing.ts"), "external change\n").unwrap();
    reject(&args).await;
    fs::write(ctx.root.join("billing.ts"), "review fix\n").unwrap();
    fs::write(path.join("partial.ts"), "other pending work\n").unwrap();
    reject(&args).await;
    assert_eq!(
        fs::read_to_string(path.join("partial.ts")).unwrap(),
        "other pending work\n"
    );
    fs::write(path.join("partial.ts"), "selected slice\n").unwrap();
    fs::write(path.join("unrelated.txt"), "preserve\n").unwrap();
    reject(&args).await;
    fs::remove_file(path.join("unrelated.txt")).unwrap();
    manage(&ctx, &args).await;
    manage(&ctx, &args).await;
    let commit = json!({"op":"commit", "groupId":"g", "message":"fix: review"});
    fs::write(ctx.root.join("billing.ts"), "new external edit\n").unwrap();
    assert!(
        !handle_manage_submit_worktree(&ctx, &commit, "Commit".into())
            .await
            .ok
    );
    fs::write(ctx.root.join("billing.ts"), "review fix\n").unwrap();
    fs::write(path.join("billing.ts"), "changed since transfer\n").unwrap();
    assert!(
        !handle_manage_submit_worktree(&ctx, &commit, "Commit".into())
            .await
            .ok
    );
    assert_eq!(git(&path, &["rev-parse", "HEAD"]), args["expectedHeadSha"]);
    assert!(git(&path, &["diff", "--cached", "--name-only"]).is_empty());
}

#[tokio::test]
async fn review_cannot_commit_on_old_authority_or_retarget_a_transferred_fix() {
    let (_dir, ctx, path, args) = review().await;
    let commit = json!({"op":"commit", "worktreePath":path, "message":"fix: review"});
    fs::write(path.join("auth.ts"), "old group only\n").unwrap();
    let denied = handle_manage_submit_worktree(&ctx, &commit, "Commit".into()).await;
    assert_eq!(denied.details.unwrap()["policyCode"], "submit_group_scope");
    assert!(denied.content.contains("reuseExistingBranch"));
    assert_eq!(git(&path, &["rev-parse", "HEAD"]), args["expectedHeadSha"]);
    fs::write(path.join("auth.ts"), "first submission\n").unwrap();
    git(&ctx.root, &["worktree", "lock", path.to_str().unwrap()]);
    assert!(
        !handle_manage_submit_worktree(&ctx, &args, "Worktree".into())
            .await
            .ok
    );
    git(&ctx.root, &["worktree", "unlock", path.to_str().unwrap()]);
    let selected = vec!["billing.ts".to_owned()];
    ctx.store
        .set_local_keep(&ctx.target, &selected, true, ctx.locale)
        .await
        .unwrap();
    assert!(
        !handle_manage_submit_worktree(&ctx, &args, "Worktree".into())
            .await
            .ok
    );
    ctx.store
        .set_local_keep(&ctx.target, &selected, false, ctx.locale)
        .await
        .unwrap();
    fs::write(ctx.root.join("partial.ts"), "different index\n").unwrap();
    git(&ctx.root, &["add", "--", "partial.ts"]);
    fs::write(ctx.root.join("partial.ts"), "local draft\n").unwrap();
    assert!(
        !handle_manage_submit_worktree(&ctx, &args, "Worktree".into())
            .await
            .ok
    );
    assert!(git(&path, &["status", "--porcelain"]).is_empty());
    let mut repair = args.clone();
    repair["fileIds"] = json!(["@2"]);
    manage(&ctx, &repair).await;
    git(&path, &["switch", "-c", "other-topic"]);
    assert!(
        !handle_manage_submit_worktree(&ctx, &commit, "Commit".into())
            .await
            .ok
    );
    assert_eq!(git(&path, &["rev-parse", "HEAD"]), args["expectedHeadSha"]);
    git(&path, &["switch", "topic"]);
    git(&path, &["commit", "--allow-empty", "-m", "external commit"]);
    let moved = git(&path, &["rev-parse", "HEAD"]);
    assert!(
        !handle_manage_submit_worktree(&ctx, &commit, "Commit".into())
            .await
            .ok
    );
    assert_eq!(git(&path, &["rev-parse", "HEAD"]), moved);
    assert!(git(&path, &["diff", "--cached", "--name-only"]).is_empty());
}
