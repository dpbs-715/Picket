use super::*;

pub(in crate::actions::coordinator) async fn context() -> (tempfile::TempDir, ActionToolContext) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    git(&root, &["init", "-b", "main"]);
    git(&root, &["config", "user.name", "Picket Test"]);
    git(&root, &["config", "user.email", "test@picket.local"]);
    fs::create_dir(root.join("reports")).unwrap();
    for (name, text) in [
        (".gitignore", "reports/\n"),
        ("tracked.txt", "first\r\nmiddle\r\nlast\r\n"),
        ("draft.txt", "keep this old draft\n"),
        ("reports/result.md", "old report\n"),
        (".env.local", "sensitive input\n"),
    ] {
        fs::write(root.join(name), text).unwrap();
    }
    git(&root, &["add", ".gitignore", "tracked.txt"]);
    git(&root, &["commit", "-m", "test: baseline"]);
    (tmp, context_for(&root, root.join("storage")).await)
}

pub(in crate::actions::coordinator) async fn context_for(
    root: &Path,
    storage_dir: std::path::PathBuf,
) -> ActionToolContext {
    let root = root.canonicalize().unwrap();
    let store = RepositoryStore::default();
    let snapshot = store.open(&root).await.unwrap();
    let tree = &snapshot.worktrees[0];
    let target = ReadTarget {
        repository_id: tree.repository_id.clone(),
        worktree_id: tree.worktree_id.clone(),
        session_id: "files-session".into(),
        scope_version: tree.status_version.clone(),
    };
    ActionToolContext {
        coordinator: CustomActionCoordinator::default(),
        store,
        profile: ActionProfileKind::CustomAction.profile(),
        emit: Arc::new(|_, _, _, _| {}),
        raw_emit: Arc::new(|_| {}),
        run_state: Arc::new(Mutex::new(ActionRunState::default())),
        grants: Arc::new(Mutex::new(SessionAuthGrants::default())),
        skills: Arc::new(RuntimeSkillSnapshot::load_from_data_dir(&storage_dir)),
        root: root.clone(),
        storage_dir,
        bundled_node_path: root.join("unused-node"),
        remotes: Vec::new(),
        frozen_selections: Vec::new(),
        live_changes: tree.files.clone(),
        local_keep_paths: HashSet::new(),
        target,
        request_id: "files-run".into(),
        run_id: "files-run".into(),
        action_id: "files-action".into(),
        action_label: "Project files".into(),
        expected_hash: "files-prompt".into(),
        locale: LanguageKind::En,
        commit_language: LanguageKind::En,
    }
}

#[tokio::test]
async fn custom_action_searches_and_reads_local_keep_with_marks_without_enabling_edits() {
    use super::super::tools_cli::handle_read_repo_tool;

    async fn search(ctx: &ActionToolContext, args: serde_json::Value) -> serde_json::Value {
        let result = handle_read_repo_tool(ctx, "search_repo", &args, "Search".into()).await;
        assert!(result.ok, "{}", result.content);
        serde_json::from_str(&result.content).unwrap()
    }

    let (_tmp, mut ctx) = context().await;
    ctx.local_keep_paths
        .extend(["tracked.txt", "draft.txt", ".env.local"].map(str::to_owned));
    let files = search(&ctx, json!({"mode":"files"})).await;
    let paths = files["results"].as_array().unwrap();
    for path in ["tracked.txt", "draft.txt"] {
        assert!(
            paths
                .iter()
                .any(|hit| hit["path"] == path && hit["localKeep"] == true)
        );
    }
    assert!(
        paths
            .iter()
            .any(|hit| hit["path"] == ".gitignore" && hit["localKeep"].is_null())
    );
    assert!(!paths.iter().any(|hit| matches!(
        hit["path"].as_str(),
        Some(".env.local" | "reports/result.md")
    )));

    let matches = search(&ctx, json!({"query":"old draft"})).await;
    assert_eq!(
        matches["results"],
        json!([
            {"path":"draft.txt", "line":1, "text":"keep this old draft", "localKeep":true}
        ])
    );
    let matching_paths = search(&ctx, json!({"query":"first", "output":"paths"})).await;
    assert_eq!(
        matching_paths["results"],
        json!([{"path":"tracked.txt", "localKeep":true}])
    );

    for args in [
        json!({"path":"tracked.txt"}),
        json!({"path":"tracked.txt","rev":"HEAD"}),
    ] {
        let read = handle_read_repo_tool(&ctx, "read_repo_file", &args, "Read".into()).await;
        assert!(
            read.ok
                && read.content.contains("Local Keep: true")
                && read.content.contains("1: first")
        );
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("tracked.txt", ctx.root.join("alias.txt")).unwrap();
        let read = handle_read_repo_tool(
            &ctx,
            "read_repo_file",
            &json!({"path":"alias.txt"}),
            "Read".into(),
        )
        .await;
        assert!(read.ok && read.content.contains("Local Keep: true"));
    }
    let sensitive = handle_read_repo_tool(
        &ctx,
        "read_repo_file",
        &json!({"path":".env.local"}),
        "Read".into(),
    )
    .await;
    assert!(!sensitive.ok && sensitive.content.contains("sensitive"));
    let edit = handle_edit_repo_file(
        &ctx,
        "kept-edit",
        &json!({"path":"tracked.txt","oldText":"first","newText":"new"}),
    )
    .await;
    assert!(!edit.ok && edit.content.contains("Local Keep"));
    assert!(!ctx.run_state.lock().unwrap().wrote_repo);

    ctx.profile = ActionProfileKind::Cpush.profile();
    let restricted = search(&ctx, json!({"query":"first"})).await;
    assert_eq!(restricted["results"], json!([]));
}

#[tokio::test]
async fn batch_edits_validate_every_replacement_before_writing_and_keep_crlf() {
    let (_tmp, ctx) = context().await;
    let rejected = handle_edit_repo_file(
        &ctx,
        "batch-reject",
        &json!({"path":"tracked.txt", "edits":[
            {"oldText":"first", "newText":"changed"}, {"oldText":"missing", "newText":"second"},
        ]}),
    )
    .await;
    assert!(!rejected.ok);
    assert_eq!(
        fs::read_to_string(ctx.root.join("tracked.txt")).unwrap(),
        "first\r\nmiddle\r\nlast\r\n"
    );
    let accepted = handle_edit_repo_file(&ctx, "batch-accept", &json!({"path":"tracked.txt", "edits":[
        {"oldText":"first\nmiddle", "newText":"one\nmiddle"}, {"oldText":"last", "newText":"three"},
    ]})).await;
    assert!(accepted.ok, "{}", accepted.content);
    let expected = "one\r\nmiddle\r\nthree\r\n";
    assert_eq!(
        fs::read_to_string(ctx.root.join("tracked.txt")).unwrap(),
        expected
    );
    assert_eq!(
        ctx.run_state.lock().unwrap().action_edited_hashes["tracked.txt"],
        sha256_hex(expected.as_bytes())
    );
}

#[tokio::test]
async fn ignored_output_replacement_requires_explicit_approval() {
    let (_tmp, ctx) = context().await;
    let status_before = git(&ctx.root, &["status", "--short"]);
    let args = json!({"path":"reports/result.md", "content":"new report\n", "replaceOutput":true});
    let draft = handle_write_repo_file(
        &ctx,
        "replace-draft",
        &json!({"path":"draft.txt", "content":"overwritten\n", "replaceOutput":true}),
    )
    .await;
    assert!(!draft.ok);
    let ordinary = handle_write_repo_file(
        &ctx,
        "replace-source",
        &json!({"path":"tracked.txt", "content":"overwritten\n", "replaceOutput":true}),
    )
    .await;
    assert!(!ordinary.ok);
    for (call_id, approve) in [("decline-report", false), ("approve-report", true)] {
        let answer = respond_to_question(
            ctx.coordinator.clone(),
            &ctx.run_id,
            &format!("confirm-{call_id}"),
            approve,
            false,
        );
        let reply = handle_write_repo_file(&ctx, call_id, &args).await;
        answer.await.unwrap();
        assert_eq!(reply.ok, approve, "{}", reply.content);
        assert_eq!(
            fs::read_to_string(ctx.root.join("reports/result.md")).unwrap(),
            if approve {
                "new report\n"
            } else {
                "old report\n"
            }
        );
    }
    assert_eq!(
        fs::read_to_string(ctx.root.join("draft.txt")).unwrap(),
        "keep this old draft\n"
    );
    assert!(
        !ctx.run_state
            .lock()
            .unwrap()
            .action_edited_hashes
            .contains_key("reports/result.md")
    );
    // The test context persists its state inside the fixture; the output itself stays ignored.
    let status_after = git(
        &ctx.root,
        &[
            "status",
            "--short",
            "--",
            "reports",
            "draft.txt",
            "tracked.txt",
        ],
    );
    assert!(status_before.contains("?? draft.txt"));
    assert_eq!(status_after, "?? draft.txt");
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn isolated_shell_marks_a_successful_but_incomplete_log() {
    use super::super::tools_shell::handle_run_project_shell;
    let (_tmp, ctx) = context().await;
    let result = handle_run_project_shell(
        &ctx, "partial-log", json!({"script":"for ((i=0;i<3200;i++)); do printf 'sample\\n'; done; printf 'status\\n' >&2"}),
    ).await;
    assert!(result.ok, "{}", result.content);
    let output: serde_json::Value = serde_json::from_str(&result.content).unwrap();
    assert_eq!(output["stdoutTruncated"], true);
    assert_eq!(output["stderrTruncated"], false);
    assert_eq!(output["stderr"].as_str().unwrap().trim(), "status");
    let reread = ctx
        .outputs()
        .read(json!({"outputId":output["outputId"],"offset":1600,"limit":1,"stream":"stdout"}));
    let page: serde_json::Value = serde_json::from_str(&reread.content).unwrap();
    assert_eq!(page["stdout"]["text"], "sample\n");
    assert_eq!(page["stdout"]["historyIncomplete"], false);
    assert!(page.get("stderr").is_none());
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn isolated_shell_skips_confirmation_but_not_sandboxing() {
    use super::super::tools_shell::handle_run_project_shell;
    let (_tmp, mut ctx) = context().await;
    ctx.emit = Arc::new(|status, _, _, _| {
        assert_ne!(
            status,
            ActionSessionStatus::NeedsDecision,
            "routine isolated shell must not prompt in this mode"
        );
    });
    let original = fs::read(ctx.root.join("tracked.txt")).unwrap();
    {
        let result = handle_run_project_shell(
            &ctx,
            "isolated-read",
            json!({"script":"cat tracked.txt | wc -l", "inputFiles":["tracked.txt"]}),
        )
        .await;
        assert!(result.ok, "{}", result.content);
        let output: serde_json::Value = serde_json::from_str(&result.content).unwrap();
        assert_eq!(output["stdout"].as_str().unwrap().trim(), "3");

        let write = handle_run_project_shell(
            &ctx,
            "isolated-write",
            json!({"script":"printf changed > tracked.txt", "inputFiles":["tracked.txt"]}),
        )
        .await;
        assert!(!write.ok, "must leave the input copy read-only");
        assert_eq!(fs::read(ctx.root.join("tracked.txt")).unwrap(), original);

        let protected = handle_run_project_shell(
            &ctx,
            "protected-input",
            json!({"script":"cat .env.local", "inputFiles":[".env.local"]}),
        )
        .await;
        assert!(!protected.ok && protected.content.contains("sensitive"));
    }
    assert!(!ctx.run_state.lock().unwrap().wrote_repo);
}
