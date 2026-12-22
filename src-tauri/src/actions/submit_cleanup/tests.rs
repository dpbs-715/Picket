use super::*;
use crate::{
    actions::{
        submit_tests::{git, setup_repo_with_bare_remote},
        submit_worktree::{commit_in_isolated_worktree, create_isolated_submit_worktree},
    },
    i18n::LanguageKind,
    repository::{RepositoryStore, types::ReadTarget},
};

#[tokio::test]
async fn cleanup_reconciles_recorded_formatting_only_when_merged_into_the_original_branch() {
    let (temp, _, repo) = setup_repo_with_bare_remote();
    fs::write(repo.join("auth.ts"), "export const auth=2\n").unwrap();
    fs::write(repo.join("billing.ts"), "export const billing=2\n").unwrap();
    fs::write(repo.join("partial.ts"), "line1-staged\nline2\n").unwrap();
    git(&repo, &["add", "--", "partial.ts"]);
    let partial = b"line1-staged\nline2-unstaged\n";
    fs::write(repo.join("partial.ts"), partial).unwrap();

    let store = RepositoryStore::default();
    let snapshot = store
        .open_with_locale(&repo, LanguageKind::En)
        .await
        .unwrap();
    let worktree = &snapshot.worktrees[0];
    let created = create_isolated_submit_worktree(
        &temp.path().join("data"),
        &snapshot.repository.id,
        &repo,
        "format-group",
        "issue-42-format",
        "origin/main",
        false,
        &worktree.files,
        crate::actions::submit_worktree::no_insertion_expected,
        async |_| Ok(()),
    )
    .await
    .unwrap();
    let isolated = Path::new(&created.worktree_path);
    commit_in_isolated_worktree(
        isolated,
        &created.transferred_paths,
        "docs: initial draft",
        false,
        None,
    )
    .await
    .unwrap();

    let formatted = b"export const auth = 2;\n";
    let formatted_billing = b"export const billing = 2;\n";
    let later_draft = b"export const billing = 2;\n// Unsubmitted follow-up\n";
    fs::write(isolated.join("auth.ts"), formatted).unwrap();
    fs::write(isolated.join("billing.ts"), formatted_billing).unwrap();
    fs::write(repo.join("auth.ts"), formatted).unwrap();
    fs::write(repo.join("billing.ts"), later_draft).unwrap();
    let action_edit_hashes = HashMap::from([
        ("auth.ts".into(), sha256_hex(formatted)),
        ("billing.ts".into(), sha256_hex(formatted_billing)),
        ("partial.ts".into(), sha256_hex(partial)),
    ]);
    let committed = commit_in_isolated_worktree(
        isolated,
        &created.transferred_paths,
        "style: format drafts",
        true,
        Some("origin"),
    )
    .await
    .unwrap();
    assert!(committed.pushed);
    let group = SubmitGroupCheckpoint {
        group_id: created.group_id,
        title: "Format example".into(),
        issue_url: None,
        issue_number: None,
        issue_closed: false,
        branch: Some(committed.branch),
        base_ref: Some(created.base_ref),
        remote: Some("origin".into()),
        verified_head_sha: Some(committed.oid.clone()),
        worktree_path: Some(created.worktree_path.clone()),
        worktree_removed: false,
        pr_url: Some("https://example.test/repo/pull/42".into()),
        pr_number: Some("42".into()),
        pr_state: Some("merged".into()),
        review_base: None,
        transferred_paths: created.transferred_paths,
        preflight_snapshots: created.preflight_snapshots,
    };
    let groups = [group];
    let evidence = CleanupEvidence {
        action_edits: action_edit_hashes,
        ..Default::default()
    };
    let clean_with_edits = || {
        cleanup_verified_submit_duplicates(
            &repo,
            "main",
            &created.original_head,
            &groups,
            Some("main"),
            &evidence,
        )
    };
    // The branch exists remotely and even the recorded MR says merged, but the live target does not.
    let unmerged = clean_with_edits().await.unwrap();
    assert!(unmerged.cleaned_paths.is_empty());
    assert!(unmerged.backup_dir.is_none());
    assert_eq!(fs::read(repo.join("auth.ts")).unwrap(), formatted);

    git(isolated, &["push", "origin", "HEAD:main"]);
    let baseline = cleanup_verified_submit_duplicates(
        &repo,
        "main",
        &created.original_head,
        &groups,
        Some("main"),
        &Default::default(),
    )
    .await
    .unwrap();
    assert!(
        baseline.cleaned_paths.is_empty(),
        "keep unrecorded later edits"
    );
    assert_eq!(fs::read(repo.join("auth.ts")).unwrap(), formatted);

    let cleanup = clean_with_edits().await.unwrap();
    assert_eq!(cleanup.cleaned_paths, ["auth.ts"]);
    assert!(
        cleanup
            .retained_paths
            .iter()
            .any(|entry| entry.path == "billing.ts")
    );
    assert!(
        cleanup
            .retained_paths
            .iter()
            .any(|entry| entry.path == "partial.ts")
    );
    let backup = PathBuf::from(cleanup.backup_dir.unwrap());
    let manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(backup.join("manifest.json")).unwrap()).unwrap();
    let saved = manifest["entries"][0]["worktreeCopyFile"].as_str().unwrap();
    assert_eq!(fs::read(backup.join(saved)).unwrap(), formatted);
    assert_eq!(git(&repo, &["rev-parse", "HEAD"]), created.original_head);
    assert_eq!(
        fs::read(repo.join("auth.ts")).unwrap(),
        b"export const auth = 1;\n"
    );
    assert_eq!(fs::read(repo.join("billing.ts")).unwrap(), later_draft);
    assert_eq!(fs::read(repo.join("partial.ts")).unwrap(), partial);
    assert_eq!(git(&repo, &["show", ":partial.ts"]), "line1-staged\nline2");

    // A real remaining local draft still blocks Pull & Rebase, even after verified cleanup.
    let target = ReadTarget {
        repository_id: snapshot.repository.id.clone(),
        worktree_id: worktree.worktree_id.clone(),
        session_id: "submit-cleanup".into(),
        scope_version: worktree.status_version.clone(),
    };
    assert!(matches!(
        store.sync_rebase_onto_upstream(&target).await.unwrap(),
        crate::repository::remote::RebaseSyncOutcome::UnsafeDirtyOverlap { overlapping_paths, .. }
            if overlapping_paths == ["billing.ts", "partial.ts"]
    ));
}
