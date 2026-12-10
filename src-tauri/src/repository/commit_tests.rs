use super::smoke::{Fixture, git};
use super::*;
use std::os::unix::fs::PermissionsExt;

mod working_gitlinks;

fn active(snapshot: &RepositorySnapshot) -> &WorktreeSnapshot {
    snapshot
        .worktrees
        .iter()
        .find(|tree| tree.worktree_id == snapshot.active_worktree_id)
        .unwrap()
}

fn select(snapshot: &RepositorySnapshot, paths: &[&str]) -> Vec<CommitSelection> {
    let tree = active(snapshot);
    paths
        .iter()
        .map(|path| {
            let file = tree
                .files
                .iter()
                .find(|file| file.path == *path)
                .unwrap_or_else(|| panic!("missing file {path} in snapshot"));
            CommitSelection {
                file_id: file.id.clone(),
                commit_token: file.commit_token.clone(),
            }
        })
        .collect()
}

fn commit_request(snapshot: &RepositorySnapshot, paths: &[&str], message: &str) -> CommitRequest {
    static REQUEST: AtomicU64 = AtomicU64::new(0);
    let tree = active(snapshot);
    CommitRequest {
        request_id: format!("commit-test-{}", REQUEST.fetch_add(1, Ordering::SeqCst)),
        target: ReadTarget {
            repository_id: tree.repository_id.clone(),
            worktree_id: tree.worktree_id.clone(),
            session_id: "commit-tests".into(),
            scope_version: "ui-scope-is-never-authorization".into(),
        },
        selections: select(snapshot, paths),
        message: message.into(),
        push: false,
        locale: crate::i18n::LanguageKind::En,
    }
}

fn text(root: &Path, args: &[&str]) -> String {
    String::from_utf8(git(root, args).unwrap())
        .unwrap()
        .trim_end_matches('\n')
        .to_owned()
}

#[tokio::test]
async fn commits_selected_partial_and_untracked_scope_while_preserving_unselected_staged_and_draft_bytes()
 {
    let fixture = Fixture::new().unwrap();
    git(&fixture.root, &["add", "--", "pnpm-lock.yaml"]).unwrap();
    git(
        &fixture.root,
        &[
            "config",
            "remote.origin.url",
            "https://no-network.picket.invalid/repository.git",
        ],
    )
    .unwrap();
    git(
        &fixture.root,
        &[
            "config",
            "remote.origin.fetch",
            "+refs/heads/*:refs/remotes/origin/*",
        ],
    )
    .unwrap();
    git(
        &fixture.root,
        &["update-ref", "refs/remotes/origin/feat/read-proof", "HEAD"],
    )
    .unwrap();
    git(
        &fixture.root,
        &["config", "branch.feat/read-proof.remote", "origin"],
    )
    .unwrap();
    git(
        &fixture.root,
        &[
            "config",
            "branch.feat/read-proof.merge",
            "refs/heads/feat/read-proof",
        ],
    )
    .unwrap();

    let store = RepositoryStore::default();
    let before = store.open(&fixture.root).await.unwrap();
    let parent = active(&before).head.clone();
    let req = commit_request(
        &before,
        &["part.txt", "\u{65b0} \u{6587}\u{4ef6}.ts"],
        "feat(proof): commit staged partial changes and new file\n\nPreserve unselected staged lockfile and unstaged draft",
    );
    let (after, commit) = store.commit(&req).await.unwrap();

    assert_eq!(commit.parent, parent);
    assert_eq!(commit.branch, "feat/read-proof");
    assert_eq!(
        commit.title,
        "feat(proof): commit staged partial changes and new file"
    );
    assert_eq!(commit.oid, text(&fixture.root, &["rev-parse", "HEAD"]));
    assert_eq!(text(&fixture.root, &["rev-list", "--count", "HEAD"]), "2");
    assert_eq!(
        text(&fixture.root, &["show", "HEAD:part.txt"]),
        "first=2\nsecond=1"
    );
    assert_eq!(
        text(&fixture.root, &["show", ":part.txt"]),
        "first=2\nsecond=1"
    );
    assert_eq!(
        fs::read(fixture.root.join("part.txt")).unwrap(),
        b"first=2\nsecond=3\n"
    );
    assert_eq!(
        text(
            &fixture.root,
            &["show", "HEAD:\u{65b0} \u{6587}\u{4ef6}.ts"]
        ),
        "export const proof = true;"
    );
    assert_eq!(
        text(&fixture.root, &["show", "HEAD:pnpm-lock.yaml"]),
        "lock: old"
    );
    assert_eq!(
        text(&fixture.root, &["show", ":pnpm-lock.yaml"]),
        "lock: updated"
    );
    assert!(
        text(&fixture.root, &["log", "-g", "-1", "--oneline", "HEAD"])
            .contains("commit: feat(proof): commit staged partial changes and new file")
    );

    let updated_tree = active(&after);
    assert_eq!(updated_tree.head.as_deref(), Some(commit.oid.as_str()));
    match &updated_tree.remote {
        Remote::Tracked { ahead, behind, .. } => assert_eq!((*ahead, *behind), (1, 0)),
        other => panic!("expected tracked remote ahead=1, got {other:?}"),
    }
    let remaining_part = updated_tree
        .files
        .iter()
        .find(|file| file.path == "part.txt")
        .unwrap();
    assert_eq!(remaining_part.range.kind, "unstaged");
    assert_eq!(
        (remaining_part.range.added, remaining_part.range.removed),
        (1, 1)
    );
    let effect = after
        .commit_selection
        .as_deref()
        .expect("fresh local commit carries its exact remaining draft");
    assert_eq!(effect.worktree_id, updated_tree.worktree_id);
    assert_eq!(effect.remaining.len(), 1);
    assert_eq!(effect.remaining[0].file_id, remaining_part.id);
    assert_eq!(
        effect.remaining[0].content_version,
        remaining_part.content_version
    );
    assert!(
        store.cached_snapshots_in_order()[0]
            .commit_selection
            .is_none(),
        "a later tray refresh must not replay commit effects"
    );
    let remaining_lock = updated_tree
        .files
        .iter()
        .find(|file| file.path == "pnpm-lock.yaml")
        .unwrap();
    assert_eq!(remaining_lock.range.kind, "staged");
    assert!(
        !updated_tree
            .files
            .iter()
            .any(|file| file.path == "\u{65b0} \u{6587}\u{4ef6}.ts")
    );
}

#[tokio::test]
async fn commits_mixed_deletions_renames_symlinks_executables_binary_and_glob_paths() {
    let fixture = Fixture::new().unwrap();
    fs::write(fixture.root.join("delete-unstaged.txt"), "remove me\n").unwrap();
    git(&fixture.root, &["add", "--", "delete-unstaged.txt"]).unwrap();
    git(&fixture.root, &["commit", "-m", "test: add delete target"]).unwrap();

    fs::remove_file(fixture.root.join("delete-unstaged.txt")).unwrap();
    git(&fixture.root, &["rm", "-f", "--", "part.txt"]).unwrap();
    fs::write(fixture.root.join("part.txt"), "recreated draft\n").unwrap();
    let renamed = "\u{65b0} \u{540d}\n\u{5b57}.lock";
    git(&fixture.root, &["mv", "--", "pnpm-lock.yaml", renamed]).unwrap();
    let script = fixture.root.join("run [glob].sh");
    fs::write(&script, "#!/bin/sh\necho ok\n").unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    fs::write(fixture.root.join("payload.bin"), [0_u8, 159, 146, 150]).unwrap();
    std::os::unix::fs::symlink("run [glob].sh", fixture.root.join("script-link")).unwrap();

    let store = RepositoryStore::default();
    let snapshot = store.open(&fixture.root).await.unwrap();
    let (after, _) = store
        .commit(&commit_request(
            &snapshot,
            &[
                "delete-unstaged.txt",
                "part.txt",
                renamed,
                "run [glob].sh",
                "payload.bin",
                "script-link",
            ],
            "#42 feat: support mixed additions deletions renames and special paths",
        ))
        .await
        .unwrap();

    assert_eq!(
        text(&fixture.root, &["show", "-s", "--format=%s", "HEAD"]),
        "#42 feat: support mixed additions deletions renames and special paths"
    );
    assert!(git(&fixture.root, &["show", "HEAD:delete-unstaged.txt"]).is_err());
    assert!(git(&fixture.root, &["show", "HEAD:part.txt"]).is_err());
    assert!(git(&fixture.root, &["show", "HEAD:pnpm-lock.yaml"]).is_err());
    assert_eq!(
        git(&fixture.root, &["show", &format!("HEAD:{renamed}")]).unwrap(),
        b"lock: old\n"
    );
    assert_eq!(
        git(&fixture.root, &["show", "HEAD:payload.bin"]).unwrap(),
        vec![0_u8, 159, 146, 150]
    );
    let tree_entries = String::from_utf8(
        git(
            &fixture.root,
            &["ls-tree", "HEAD", "--", "run [glob].sh", "script-link"],
        )
        .unwrap(),
    )
    .unwrap();
    assert!(tree_entries.contains("100755 blob "));
    assert!(tree_entries.contains("120000 blob "));
    assert_eq!(
        fs::read(fixture.root.join("part.txt")).unwrap(),
        b"recreated draft\n"
    );
    assert_eq!(
        fs::read(fixture.root.join(renamed)).unwrap(),
        b"lock: updated\n"
    );
    let remaining_paths: Vec<_> = active(&after)
        .files
        .iter()
        .map(|file| (file.path.as_str(), file.git_status.as_str()))
        .collect();
    assert_eq!(
        remaining_paths,
        vec![
            ("part.txt", "??"),
            (renamed, ".M"),
            ("\u{65b0} \u{6587}\u{4ef6}.ts", "??")
        ]
    );
}

#[tokio::test]
async fn allows_direct_commit_on_main_and_master_while_refusing_detached_head_until_branched() {
    for main_branch in ["main", "master"] {
        let fixture = Fixture::new().unwrap();
        git(&fixture.root, &["branch", "-m", main_branch]).unwrap();
        let store = RepositoryStore::default();
        let snapshot = store.open(&fixture.root).await.unwrap();
        let (_, commit) = store
            .commit(&commit_request(
                &snapshot,
                &["part.txt"],
                &format!("feat: direct commit on {main_branch}"),
            ))
            .await
            .unwrap();
        assert_eq!(commit.branch, main_branch);
        assert_eq!(text(&fixture.root, &["rev-list", "--count", "HEAD"]), "2");
        assert_eq!(
            text(&fixture.root, &["show", "HEAD:part.txt"]),
            "first=2\nsecond=1"
        );
        assert_eq!(
            fs::read(fixture.root.join("part.txt")).unwrap(),
            b"first=2\nsecond=3\n"
        );
    }

    let detached_fixture = Fixture::new().unwrap();
    git(&detached_fixture.root, &["checkout", "--detach"]).unwrap();
    let store = RepositoryStore::default();
    let snapshot = store.open(&detached_fixture.root).await.unwrap();
    let error = store
        .commit(&commit_request(&snapshot, &["part.txt"], "feat: detached"))
        .await
        .unwrap_err();
    assert_eq!(error.code, crate::error::AppErrorCode::CommitDetachedHead);
    assert!(error.message.contains("detached HEAD"), "{error}");
    assert_eq!(
        text(&detached_fixture.root, &["rev-list", "--count", "HEAD"]),
        "1"
    );
}

#[tokio::test]
async fn unrelated_changes_and_partial_draft_edits_succeed_while_stale_selected_scope_pauses() {
    let fixture = Fixture::new().unwrap();
    let store = RepositoryStore::default();
    let snapshot = store.open(&fixture.root).await.unwrap();
    // Unrelated unselected file staged + new untracked file + unstaged half of partial file edited:
    fs::write(
        fixture.root.join("pnpm-lock.yaml"),
        "lock: newer-unrelated\n",
    )
    .unwrap();
    git(&fixture.root, &["add", "--", "pnpm-lock.yaml"]).unwrap();
    fs::write(fixture.root.join("unrelated.md"), "keep me\n").unwrap();
    fs::write(
        fixture.root.join("part.txt"),
        "first=2\nsecond=updated-draft\n",
    )
    .unwrap();

    store
        .commit(&commit_request(
            &snapshot,
            &["part.txt"],
            "feat: commit partial only",
        ))
        .await
        .unwrap();
    assert_eq!(
        text(&fixture.root, &["show", "HEAD:part.txt"]),
        "first=2\nsecond=1"
    );
    assert_eq!(
        fs::read(fixture.root.join("part.txt")).unwrap(),
        b"first=2\nsecond=updated-draft\n"
    );
    assert_eq!(
        text(&fixture.root, &["show", ":pnpm-lock.yaml"]),
        "lock: newer-unrelated"
    );
    assert_eq!(
        text(&fixture.root, &["show", "HEAD:pnpm-lock.yaml"]),
        "lock: old"
    );

    for stale_case in [
        "unstaged-edit",
        "missing-literal",
        "chmod",
        "staged-index",
        "staged-becomes-partial",
        "head",
        "branch",
    ] {
        let fixture = Fixture::new().unwrap();
        if stale_case == "missing-literal" {
            fs::write(fixture.root.join("literal-missing.txt"), "missing").unwrap();
        } else if stale_case == "staged-becomes-partial" {
            fs::write(fixture.root.join("part.txt"), "first=2\nsecond=1\n").unwrap();
        }
        let store = RepositoryStore::default();
        let snapshot = store.open(&fixture.root).await.unwrap();
        let target_path = if stale_case == "missing-literal" {
            "literal-missing.txt"
        } else if stale_case == "unstaged-edit" || stale_case == "chmod" {
            "\u{65b0} \u{6587}\u{4ef6}.ts"
        } else {
            "part.txt"
        };
        let operation = commit_request(&snapshot, &[target_path], "feat: must pause");
        match stale_case {
            "unstaged-edit" => {
                fs::write(
                    fixture.root.join("\u{65b0} \u{6587}\u{4ef6}.ts"),
                    "export const proof = false;\n",
                )
                .unwrap();
            }
            "missing-literal" => {
                fs::remove_file(fixture.root.join("literal-missing.txt")).unwrap();
            }
            "chmod" => {
                fs::set_permissions(
                    fixture.root.join("\u{65b0} \u{6587}\u{4ef6}.ts"),
                    fs::Permissions::from_mode(0o755),
                )
                .unwrap();
            }
            "staged-index" => {
                git(&fixture.root, &["add", "--", "part.txt"]).unwrap();
            }
            "staged-becomes-partial" => {
                fs::write(fixture.root.join("part.txt"), "first=2\nsecond=later\n").unwrap();
            }
            "head" => {
                git(&fixture.root, &["commit", "-m", "test: external commit"]).unwrap();
            }
            "branch" => {
                git(&fixture.root, &["switch", "-c", "feat/external"]).unwrap();
            }
            _ => unreachable!(),
        }
        let expected_commits = text(&fixture.root, &["rev-list", "--count", "HEAD"]);
        let error = store.commit(&operation).await.unwrap_err();
        assert!(
            error.message.contains("changed") || error.message.contains("paused"),
            "{stale_case}: {error}"
        );
        assert_eq!(
            text(&fixture.root, &["rev-list", "--count", "HEAD"]),
            expected_commits,
            "{stale_case} unexpectedly wrote a commit"
        );
        assert!(!fixture.root.join(".git/index.lock").exists());
    }
}

#[tokio::test]
async fn post_commit_hook_with_inherited_pipes_does_not_keep_the_repository_locked() {
    let fixture = Fixture::new().unwrap();
    let hook = fixture.root.join(".git/hooks/post-commit");
    fs::write(&hook, "#!/bin/sh\n/bin/sleep 12 &\nexit 0\n").unwrap();
    fs::set_permissions(hook, fs::Permissions::from_mode(0o755)).unwrap();
    let store = RepositoryStore::default();
    let before = store.open(&fixture.root).await.unwrap();
    let request = commit_request(
        &before,
        &["part.txt"],
        "feat: finish despite open hook pipes",
    );
    let (after, result) =
        tokio::time::timeout(std::time::Duration::from_secs(8), store.commit(&request))
            .await
            .expect("a background job must not keep a finished commit waiting")
            .unwrap();
    assert_eq!(active(&after).head.as_deref(), Some(result.oid.as_str()));
    assert_eq!(text(&fixture.root, &["rev-list", "--count", "HEAD"]), "2");
    let reread = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        store.refresh(&request.target),
    )
    .await
    .expect("the repository gate must be available after the commit")
    .unwrap();
    assert_eq!(active(&reread).head.as_deref(), Some(result.oid.as_str()));
}

#[tokio::test]
async fn executes_real_hooks_including_custom_hooks_path_and_aborts_on_rejection_or_hook_mutation()
{
    // 1. Passing pre-commit (with glob pathspec check on staged scope), commit-msg trailer, and post-commit:
    let fixture = Fixture::new().unwrap();
    let hooks_dir = fixture.root.join(".git/hooks");
    let pre_commit = hooks_dir.join("pre-commit");
    fs::write(
        &pre_commit,
        concat!(
            "#!/bin/sh\n",
            "set -e\n",
            "STAGED=$(/usr/bin/git diff --cached --name-only -- '*.txt')\n",
            "[ \"$STAGED\" = \"part.txt\" ]\n",
            "CONTENT=$(/usr/bin/git show :part.txt)\n",
            "[ \"$CONTENT\" = \"$(printf 'first=2\\nsecond=1')\" ]\n"
        ),
    )
    .unwrap();
    fs::set_permissions(&pre_commit, fs::Permissions::from_mode(0o755)).unwrap();

    let commit_msg = hooks_dir.join("commit-msg");
    fs::write(
        &commit_msg,
        "#!/bin/sh\nprintf '\\nSigned-off-by: Hook <hook@picket.invalid>\\n' >> \"$1\"\n",
    )
    .unwrap();
    fs::set_permissions(&commit_msg, fs::Permissions::from_mode(0o755)).unwrap();

    let post_marker = fixture.root.parent().unwrap().join("post-commit-ran");
    let post_commit = hooks_dir.join("post-commit");
    fs::write(
        &post_commit,
        format!(
            "#!/bin/sh\n/usr/bin/git rev-parse HEAD > '{}'\n",
            post_marker.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&post_commit, fs::Permissions::from_mode(0o755)).unwrap();

    let store = RepositoryStore::default();
    let snapshot = store.open(&fixture.root).await.unwrap();
    let (_, created) = store
        .commit(&commit_request(
            &snapshot,
            &["part.txt"],
            "feat: verified by hooks",
        ))
        .await
        .unwrap();
    let body = text(&fixture.root, &["log", "-1", "--format=%B", "HEAD"]);
    assert!(
        body.contains("Signed-off-by: Hook <hook@picket.invalid>"),
        "{body}"
    );
    assert_eq!(
        fs::read_to_string(&post_marker).unwrap().trim(),
        created.oid
    );

    // 2. Custom relative core.hooksPath (.husky):
    let husky_fixture = Fixture::new().unwrap();
    let husky = husky_fixture.root.join(".husky");
    fs::create_dir(&husky).unwrap();
    fs::write(husky.join("pre-commit"), "#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(husky.join("pre-commit"), fs::Permissions::from_mode(0o755)).unwrap();
    git(&husky_fixture.root, &["config", "core.hooksPath", ".husky"]).unwrap();
    git(&husky_fixture.root, &["add", "--", ".husky/pre-commit"]).unwrap();
    git(&husky_fixture.root, &["commit", "-m", "chore: add husky"]).unwrap();
    let husky_store = RepositoryStore::default();
    let husky_snap = husky_store.open(&husky_fixture.root).await.unwrap();
    husky_store
        .commit(&commit_request(
            &husky_snap,
            &["\u{65b0} \u{6587}\u{4ef6}.ts"],
            "feat: husky pass",
        ))
        .await
        .unwrap();
    assert_eq!(
        text(
            &husky_fixture.root,
            &["show", "HEAD:\u{65b0} \u{6587}\u{4ef6}.ts"]
        ),
        "export const proof = true;"
    );

    // 3. Hook rejection (pre-commit & commit-msg) keeps index, drafts, and HEAD intact:
    let reject_fixture = Fixture::new().unwrap();
    let reject_hook = reject_fixture.root.join(".git/hooks/commit-msg");
    fs::write(
        &reject_hook,
        "#!/bin/sh\necho 'missing ticket id' >&2\nexit 1\n",
    )
    .unwrap();
    fs::set_permissions(&reject_hook, fs::Permissions::from_mode(0o755)).unwrap();
    let before_index = git(&reject_fixture.root, &["ls-files", "--stage", "-z"]).unwrap();
    let reject_store = RepositoryStore::default();
    let reject_snap = reject_store.open(&reject_fixture.root).await.unwrap();
    let error = reject_store
        .commit(&commit_request(
            &reject_snap,
            &["part.txt"],
            "feat: rejected",
        ))
        .await
        .unwrap_err();
    assert!(
        error.message.contains("commit-msg") && error.message.contains("missing ticket id"),
        "{error}"
    );
    assert_eq!(
        text(&reject_fixture.root, &["rev-list", "--count", "HEAD"]),
        "1"
    );
    assert_eq!(
        git(&reject_fixture.root, &["ls-files", "--stage", "-z"]).unwrap(),
        before_index
    );

    // 4. Hook mutating files + git add + exiting 0 MUST NOT write an unauthorized commit:
    for exit_code in [0, 1] {
        let mutating_fixture = Fixture::new().unwrap();
        let mutating_hook = mutating_fixture.root.join(".git/hooks/pre-commit");
        fs::write(
            &mutating_hook,
            format!(
                "#!/bin/sh\nprintf 'hook-injected\\n' >> part.txt\n/usr/bin/git add part.txt\nexit {exit_code}\n"
            ),
        )
        .unwrap();
        fs::set_permissions(&mutating_hook, fs::Permissions::from_mode(0o755)).unwrap();
        let orig_index = git(&mutating_fixture.root, &["ls-files", "--stage", "-z"]).unwrap();
        let mutating_store = RepositoryStore::default();
        let mutating_snap = mutating_store.open(&mutating_fixture.root).await.unwrap();
        let error = mutating_store
            .commit(&commit_request(
                &mutating_snap,
                &["part.txt"],
                "feat: hook mutation",
            ))
            .await
            .unwrap_err();
        assert!(
            error.message.contains("hook") && error.message.contains("modified"),
            "{exit_code}: {error}"
        );
        assert_eq!(
            text(&mutating_fixture.root, &["rev-list", "--count", "HEAD"]),
            "1",
            "hook exit {exit_code} must never advance HEAD when mutating content"
        );
        assert_eq!(
            git(&mutating_fixture.root, &["ls-files", "--stage", "-z"]).unwrap(),
            orig_index,
            "real .git/index must remain untouched when hook mutates selected.index"
        );
    }
}

#[tokio::test]
async fn refuses_locks_ongoing_operations_conflicts_submodules_sparse_flags_and_clean_filters() {
    for marker in ["index.lock", "HEAD.lock", "MERGE_HEAD", "rebase-merge"] {
        let fixture = Fixture::new().unwrap();
        let store = RepositoryStore::default();
        let snapshot = store.open(&fixture.root).await.unwrap();
        let marker_path = fixture.root.join(".git").join(marker);
        if marker == "rebase-merge" {
            fs::create_dir(&marker_path).unwrap();
        } else {
            fs::write(&marker_path, "locked").unwrap();
        }
        let error = store
            .commit(&commit_request(&snapshot, &["part.txt"], "feat: blocked"))
            .await
            .unwrap_err();
        assert!(error.message.contains(marker), "{marker}: {error}");
        assert_eq!(text(&fixture.root, &["rev-list", "--count", "HEAD"]), "1");
    }

    // Real conflict:
    let conflict_fixture = Fixture::new().unwrap();
    git(
        &conflict_fixture.root,
        &[
            "add",
            "--",
            "part.txt",
            "pnpm-lock.yaml",
            "\u{65b0} \u{6587}\u{4ef6}.ts",
        ],
    )
    .unwrap();
    git(&conflict_fixture.root, &["commit", "-m", "test: base"]).unwrap();
    git(&conflict_fixture.root, &["branch", "other"]).unwrap();
    fs::write(conflict_fixture.root.join("part.txt"), "ours\n").unwrap();
    git(&conflict_fixture.root, &["commit", "-am", "test: ours"]).unwrap();
    git(&conflict_fixture.root, &["checkout", "other"]).unwrap();
    fs::write(conflict_fixture.root.join("part.txt"), "theirs\n").unwrap();
    git(&conflict_fixture.root, &["commit", "-am", "test: theirs"]).unwrap();
    assert!(git(&conflict_fixture.root, &["merge", "feat/read-proof"]).is_err());
    fs::write(conflict_fixture.root.join("clean.txt"), "clean\n").unwrap();
    let conflict_store = RepositoryStore::default();
    let conflict_snap = conflict_store.open(&conflict_fixture.root).await.unwrap();
    let conflict_err = conflict_store
        .commit(&commit_request(
            &conflict_snap,
            &["clean.txt"],
            "feat: blocked by conflict",
        ))
        .await
        .unwrap_err();
    assert!(
        conflict_err.message.contains("conflict") || conflict_err.message.contains("MERGE_HEAD"),
        "{conflict_err}"
    );

    // Unselected rename source slot collision:
    let rename_fixture = Fixture::new().unwrap();
    git(
        &rename_fixture.root,
        &["mv", "--", "pnpm-lock.yaml", "moved.lock"],
    )
    .unwrap();
    fs::write(
        rename_fixture.root.join("pnpm-lock.yaml"),
        "recreated at old slot\n",
    )
    .unwrap();
    let rename_store = RepositoryStore::default();
    let rename_snap = rename_store.open(&rename_fixture.root).await.unwrap();
    let slot_err = rename_store
        .commit(&commit_request(
            &rename_snap,
            &["pnpm-lock.yaml"],
            "feat: colliding slot",
        ))
        .await
        .unwrap_err();
    assert!(slot_err.message.contains("rename"), "{slot_err}");

    // Unused global-like filter config is allowed, but selected unstaged file needing clean filter is refused:
    let filter_fixture = Fixture::new().unwrap();
    git(&filter_fixture.root, &["config", "filter.lfs.clean", "cat"]).unwrap();
    let filter_store = RepositoryStore::default();
    let filter_snap = filter_store.open(&filter_fixture.root).await.unwrap();
    fs::write(
        filter_fixture.root.join(".gitattributes"),
        "*.ts filter=lfs\n",
    )
    .unwrap();
    let filter_err = filter_store
        .commit(&commit_request(
            &filter_snap,
            &["\u{65b0} \u{6587}\u{4ef6}.ts"],
            "feat: filter blocked",
        ))
        .await
        .unwrap_err();
    assert_eq!(
        filter_err.code,
        crate::error::AppErrorCode::CommitExternalFilterBlocked
    );
    assert!(filter_err.is_unsupported_commit_guard());
    assert!(
        filter_err.message.contains("external Git filter"),
        "{filter_err}"
    );

    // Repository sparse-checkout and selected skip-worktree flag are refused:
    let sparse_fixture = Fixture::new().unwrap();
    let sparse_store = RepositoryStore::default();
    let sparse_snap = sparse_store.open(&sparse_fixture.root).await.unwrap();
    git(
        &sparse_fixture.root,
        &["config", "core.sparseCheckout", "true"],
    )
    .unwrap();
    let sparse_err = sparse_store
        .commit(&commit_request(&sparse_snap, &["part.txt"], "feat: sparse"))
        .await
        .unwrap_err();
    assert_eq!(
        sparse_err.code,
        crate::error::AppErrorCode::CommitSparseOrHiddenFlag
    );
    assert!(sparse_err.is_unsupported_commit_guard());
    assert!(sparse_err.message.contains("skip-worktree"), "{sparse_err}");

    let hidden_sel_fixture = Fixture::new().unwrap();
    let hidden_sel_store = RepositoryStore::default();
    let hidden_sel_snap = hidden_sel_store
        .open(&hidden_sel_fixture.root)
        .await
        .unwrap();
    git(
        &hidden_sel_fixture.root,
        &["update-index", "--skip-worktree", "--", "part.txt"],
    )
    .unwrap();
    let hidden_sel_err = hidden_sel_store
        .commit(&commit_request(
            &hidden_sel_snap,
            &["part.txt"],
            "feat: selected hidden flag",
        ))
        .await
        .unwrap_err();
    assert_eq!(
        hidden_sel_err.code,
        crate::error::AppErrorCode::CommitSparseOrHiddenFlag
    );
    assert!(hidden_sel_err.is_unsupported_commit_guard());
    assert!(
        hidden_sel_err.message.contains("skip-worktree"),
        "{hidden_sel_err}"
    );
}

#[tokio::test]
async fn commits_one_selected_submodule_without_committing_metadata_or_other_pointers() {
    let fixture = Fixture::new().unwrap();
    let store = RepositoryStore::default();
    fs::write(
        fixture.root.join(".gitmodules"),
        "[submodule \"vendor/submodule\"]\n\tpath = vendor/submodule\n\turl = ../submodule.git\n",
    )
    .unwrap();
    let head_oid = text(&fixture.root, &["rev-parse", "HEAD"]);
    git(&fixture.root, &["add", "--", ".gitmodules"]).unwrap();
    let stage_pointer = |path: &str, oid: &str| {
        git(
            &fixture.root,
            &[
                "update-index",
                "--add",
                "--cacheinfo",
                &format!("160000,{oid},{path}"),
            ],
        )
        .unwrap();
    };
    stage_pointer("vendor/submodule", &head_oid);
    stage_pointer("vendor/other", &head_oid);
    git(&fixture.root, &["config", "diff.ignoreSubmodules", "all"]).unwrap();
    let before = store.open(&fixture.root).await.unwrap();
    let new_oid = text(
        &fixture.root,
        &["commit-tree", "HEAD^{tree}", "-m", "chore: updated vendor"],
    );
    stage_pointer("vendor/submodule", &new_oid);
    let stale_pointer = store
        .commit(&commit_request(
            &before,
            &["vendor/submodule"],
            "feat: submodule",
        ))
        .await
        .unwrap_err();
    assert_eq!(
        stale_pointer.code,
        crate::error::AppErrorCode::CommitScopeChanged
    );
    let protected_index = ["ls-files", "--stage", "--", ".gitmodules", "vendor/other"];
    let stage_before = git(&fixture.root, &protected_index).unwrap();
    let snapshot = store.open(&fixture.root).await.unwrap();
    let tree = active(&snapshot);
    assert!(tree.submodule_changes.is_empty());
    assert_eq!(
        tree.files
            .iter()
            .filter(|file| file.submodule == Some(true))
            .count(),
        2
    );
    assert!(
        tree.files
            .iter()
            .any(|file| file.path == ".gitmodules" && file.submodule.is_none())
    );
    let (after, _) = store
        .commit(&commit_request(
            &snapshot,
            &["part.txt"],
            "fix: update part",
        ))
        .await
        .unwrap();
    assert_eq!(active(&after).submodule_changes, tree.submodule_changes);
    assert_eq!(
        text(
            &fixture.root,
            &["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"]
        ),
        "part.txt"
    );
    assert_eq!(git(&fixture.root, &protected_index).unwrap(), stage_before,);
    let (after, _) = store
        .commit(&commit_request(
            &after,
            &["vendor/submodule"],
            "feat: add vendor submodule",
        ))
        .await
        .unwrap();
    assert_eq!(
        text(
            &fixture.root,
            &["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"]
        ),
        "vendor/submodule"
    );
    assert!(text(&fixture.root, &["ls-tree", "HEAD", "vendor/submodule"]).contains(&new_oid));
    assert_eq!(git(&fixture.root, &protected_index).unwrap(), stage_before);
    store
        .commit(&commit_request(
            &after,
            &[".gitmodules"],
            "docs: register vendor source",
        ))
        .await
        .unwrap();
    assert_eq!(
        text(
            &fixture.root,
            &["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"]
        ),
        ".gitmodules"
    );
}

#[tokio::test]
async fn deduplicates_identical_requests_rejects_mismatched_or_interrupted_records_and_enforces_tokens()
 {
    let fixture = Fixture::new().unwrap();
    let store = RepositoryStore::default();
    let snapshot = store.open(&fixture.root).await.unwrap();
    let mut operation = commit_request(&snapshot, &["part.txt"], "feat: idempotent commit");
    operation.request_id = "idempotent-req-1".into();

    let (first_res, second_res) = tokio::join!(store.commit(&operation), store.commit(&operation));
    let (_, first_commit) = first_res.unwrap();
    let (_, second_commit) = second_res.unwrap();
    assert_eq!(first_commit, second_commit);
    assert_eq!(text(&fixture.root, &["rev-list", "--count", "HEAD"]), "2");

    // Reusing same request_id with a different message must fail:
    let mut reused = operation.clone();
    reused.message = "feat: different message".into();
    assert!(
        store
            .commit(&reused)
            .await
            .unwrap_err()
            .message
            .contains("No new commit was created")
    );

    // Interrupted journal record must never auto-repeat:
    let next_snap = store.open(&fixture.root).await.unwrap();
    let mut interrupted = commit_request(
        &next_snap,
        &["\u{65b0} \u{6587}\u{4ef6}.ts"],
        "feat: interrupted",
    );
    interrupted.request_id = "interrupted-req-1".into();
    let journal = fixture.root.join(".git/picket/commits");
    fs::create_dir_all(&journal).unwrap();
    fs::write(
        journal.join("interrupted-req-1.json"),
        serde_json::to_vec(&serde_json::json!({
            "repositoryId": interrupted.target.repository_id,
            "worktreeId": interrupted.target.worktree_id,
            "parent": active(&next_snap).head,
            "branch": active(&next_snap).branch,
            "tree": "deadbeef",
            "paths": ["\u{65b0} \u{6587}\u{4ef6}.ts"],
            "selections": interrupted.selections,
            "rawMessage": interrupted.message,
            "commit": null
        }))
        .unwrap(),
    )
    .unwrap();
    let interrupted_err = store.commit(&interrupted).await.unwrap_err();
    assert!(
        interrupted_err.message.contains("interrupted"),
        "{interrupted_err}"
    );
    assert_eq!(text(&fixture.root, &["rev-list", "--count", "HEAD"]), "2");

    // Forged tokens, branchToken, UI scopeVersion, empty message, and push=true on local-only endpoint are rejected:
    let mut bad_token = commit_request(
        &next_snap,
        &["\u{65b0} \u{6587}\u{4ef6}.ts"],
        "feat: forged",
    );
    bad_token.selections[0].commit_token = active(&next_snap).branch_token.clone().unwrap();
    assert!(
        store
            .commit(&bad_token)
            .await
            .unwrap_err()
            .message
            .contains("scope token")
    );

    let mut push_req = commit_request(
        &next_snap,
        &["\u{65b0} \u{6587}\u{4ef6}.ts"],
        "feat: push on local endpoint",
    );
    push_req.push = true;
    assert!(
        store
            .commit(&push_req)
            .await
            .unwrap_err()
            .message
            .contains("Local-only commit endpoint")
    );

    let mut empty_msg = commit_request(&next_snap, &["\u{65b0} \u{6587}\u{4ef6}.ts"], "   \n\t  ");
    empty_msg.request_id = "empty-msg-1".into();
    assert!(
        store
            .commit(&empty_msg)
            .await
            .unwrap_err()
            .message
            .contains("commit message")
    );

    // Wire format rejects arbitrary paths, flags, or shell fields:
    for extra in ["path", "paths", "shell", "noVerify", "amend"] {
        assert!(
            serde_json::from_value::<CommitRequest>(serde_json::json!({
                "requestId": "wire-1",
                "target": {
                    "repositoryId": "r",
                    "worktreeId": "w",
                    "sessionId": "s",
                    "scopeVersion": "v"
                },
                "selections": [{ "fileId": "f", "commitToken": "t" }],
                "message": "feat: wire",
                "push": false,
                extra: "forbidden"
            }))
            .is_err()
        );
    }
}

#[tokio::test]
async fn supports_unborn_branch_initial_commit_linked_worktrees_and_missing_git_identity_error() {
    // 1. Unborn branch root commit + missing user.name/email recovery:
    let temp = tempfile::tempdir().unwrap();
    git(temp.path(), &["init", "-b", "feat/initial"]).unwrap();
    git(temp.path(), &["config", "user.name", ""]).unwrap();
    git(temp.path(), &["config", "user.email", ""]).unwrap();
    git(temp.path(), &["config", "user.useConfigOnly", "true"]).unwrap();
    fs::write(temp.path().join("first.ts"), "export const a = 1;\n").unwrap();
    fs::write(
        temp.path().join("keep-untracked.ts"),
        "export const b = 2;\n",
    )
    .unwrap();

    let store = RepositoryStore::default();
    let snap = store.open(temp.path()).await.unwrap();
    let missing_ident_err = store
        .commit(&commit_request(
            &snap,
            &["first.ts"],
            "feat: initial root commit",
        ))
        .await
        .unwrap_err();
    assert!(
        missing_ident_err.message.contains("user.name"),
        "{missing_ident_err}"
    );
    assert!(git(temp.path(), &["rev-parse", "--verify", "HEAD"]).is_err());

    git(temp.path(), &["config", "user.name", "Picket Init"]).unwrap();
    git(
        temp.path(),
        &["config", "user.email", "init@picket.invalid"],
    )
    .unwrap();
    let (after_init, root_commit) = store
        .commit(&commit_request(
            &snap,
            &["first.ts"],
            "feat: initial root commit",
        ))
        .await
        .unwrap();
    assert!(root_commit.parent.is_none());
    assert_eq!(text(temp.path(), &["rev-list", "--count", "HEAD"]), "1");
    assert_eq!(
        text(temp.path(), &["show", "HEAD:first.ts"]),
        "export const a = 1;"
    );
    assert!(git(temp.path(), &["show", "HEAD:keep-untracked.ts"]).is_err());
    assert_eq!(active(&after_init).files.len(), 1);
    assert_eq!(active(&after_init).files[0].path, "keep-untracked.ts");

    // 2. Linked worktree commit leaves main worktree untouched:
    let fixture = Fixture::new().unwrap();
    let linked = fixture.root.parent().unwrap().join("linked worktree");
    fs::write(linked.join("linked-only.ts"), "export const linked = 1;\n").unwrap();
    let wt_store = RepositoryStore::default();
    let wt_snap = wt_store.open(&linked).await.unwrap();
    let (_, wt_commit) = wt_store
        .commit(&commit_request(
            &wt_snap,
            &["linked-only.ts"],
            "feat: linked worktree commit",
        ))
        .await
        .unwrap();
    assert_eq!(wt_commit.branch, "feat/linked");
    assert_eq!(
        text(&linked, &["show", "HEAD:linked-only.ts"]),
        "export const linked = 1;"
    );
    fixture.verify_unchanged().unwrap();
}

#[tokio::test]
async fn local_keep_invalidates_stale_tokens_excludes_by_default_preserves_staged_and_allows_explicit_commit()
 {
    let fixture = Fixture::new().unwrap();
    fs::write(
        fixture.root.join("normal.ts"),
        "export const feature = true;\n",
    )
    .unwrap();
    fs::write(
        fixture.root.join("local-script.sh"),
        "#!/bin/sh\necho local\n",
    )
    .unwrap();
    git(&fixture.root, &["add", "--", "pnpm-lock.yaml"]).unwrap();

    let store = RepositoryStore::default();
    let before_keep = store.open(&fixture.root).await.unwrap();
    let stale_part_req = commit_request(&before_keep, &["part.txt"], "feat: stale before keep");

    let target = ReadTarget {
        repository_id: active(&before_keep).repository_id.clone(),
        worktree_id: active(&before_keep).worktree_id.clone(),
        session_id: "commit-local-keep".into(),
        scope_version: active(&before_keep).status_version.clone(),
    };

    // Mark partially-staged `part.txt`, staged `pnpm-lock.yaml`, and untracked `local-script.sh` as Local Keep:
    let after_keep = store
        .set_local_keep(
            &target,
            &[
                "part.txt".into(),
                "pnpm-lock.yaml".into(),
                "local-script.sh".into(),
            ],
            true,
            crate::i18n::LanguageKind::En,
        )
        .await
        .unwrap();

    // 1. Stale commitToken minted BEFORE `set_local_keep` must be rejected by Rust:
    let stale_err = store.commit(&stale_part_req).await.unwrap_err();
    assert!(
        stale_err.message.contains("expired")
            || stale_err.message.contains("token")
            || stale_err.message.contains("scope"),
        "expected token invalidation error, got: {stale_err}"
    );
    assert_eq!(text(&fixture.root, &["rev-list", "--count", "HEAD"]), "1");

    // 2. Default non-Local-Keep scope commits `normal.ts` while preserving staged & unstaged drafts of kept files:
    let default_paths: Vec<&str> = active(&after_keep)
        .files
        .iter()
        .filter(|f| !f.local_keep && !f.ignored_for_review && f.path == "normal.ts")
        .map(|f| f.path.as_str())
        .collect();
    assert_eq!(default_paths, vec!["normal.ts"]);
    let (after_normal_commit, _) = store
        .commit(&commit_request(
            &after_keep,
            &default_paths,
            "feat: commit only normal changes",
        ))
        .await
        .unwrap();

    assert_eq!(text(&fixture.root, &["rev-list", "--count", "HEAD"]), "2");
    assert_eq!(
        text(&fixture.root, &["show", "HEAD:normal.ts"]),
        "export const feature = true;"
    );
    assert!(git(&fixture.root, &["show", "HEAD:local-script.sh"]).is_err());
    // Kept `part.txt` still has its staged change (`first=2\nsecond=1`) AND unstaged draft (`first=2\nsecond=3\n`):
    let kept_part = active(&after_normal_commit)
        .files
        .iter()
        .find(|f| f.path == "part.txt")
        .unwrap();
    assert!(kept_part.local_keep);
    assert_eq!(kept_part.range.kind, "partial");
    assert_eq!(
        fs::read(fixture.root.join("part.txt")).unwrap(),
        b"first=2\nsecond=3\n"
    );
    // Kept staged `pnpm-lock.yaml` was NOT leaked into the commit and stays staged:
    let kept_lock = active(&after_normal_commit)
        .files
        .iter()
        .find(|f| f.path == "pnpm-lock.yaml")
        .unwrap();
    assert!(kept_lock.local_keep);
    assert_eq!(kept_lock.range.kind, "staged");

    // 3. Explicitly selecting a Local Keep file (`part.txt`) with its current commitToken commits only its staged range and preserves unstaged draft:
    let (after_explicit_keep_commit, _) = store
        .commit(&commit_request(
            &after_normal_commit,
            &["part.txt"],
            "chore: explicitly include local keep staged part",
        ))
        .await
        .unwrap();
    assert_eq!(text(&fixture.root, &["rev-list", "--count", "HEAD"]), "3");
    assert_eq!(
        text(&fixture.root, &["show", "HEAD:part.txt"]),
        "first=2\nsecond=1"
    );
    assert_eq!(
        fs::read(fixture.root.join("part.txt")).unwrap(),
        b"first=2\nsecond=3\n"
    );
    let remaining_part = active(&after_explicit_keep_commit)
        .files
        .iter()
        .find(|f| f.path == "part.txt")
        .unwrap();
    assert!(remaining_part.local_keep);
    assert_eq!(remaining_part.range.kind, "unstaged");
    assert!(
        active(&after_explicit_keep_commit)
            .files
            .iter()
            .any(|f| f.path == "local-script.sh" && f.local_keep)
    );
}

#[tokio::test]
async fn allows_normal_commits_with_untouched_submodules_and_unrelated_hidden_flags() {
    let fixture = Fixture::new().unwrap();
    // Commit a clean baseline first and add a tracked 160000 submodule entry with a matching nested repo.
    let sub_dir = fixture.root.join("vendor/skill-sub");
    fs::create_dir_all(&sub_dir).unwrap();
    git(&sub_dir, &["init", "-b", "main"]).unwrap();
    git(&sub_dir, &["config", "user.name", "Sub Tester"]).unwrap();
    git(&sub_dir, &["config", "user.email", "sub@picket.invalid"]).unwrap();
    git(&sub_dir, &["config", "commit.gpgSign", "false"]).unwrap();
    fs::write(sub_dir.join("SKILL.md"), "# skill\n").unwrap();
    git(&sub_dir, &["add", "SKILL.md"]).unwrap();
    git(&sub_dir, &["commit", "-m", "feat: sub v1"]).unwrap();
    let sub_v1 = text(&sub_dir, &["rev-parse", "HEAD"]);

    git(
        &fixture.root,
        &[
            "add",
            "--",
            "part.txt",
            "pnpm-lock.yaml",
            "\u{65b0} \u{6587}\u{4ef6}.ts",
        ],
    )
    .unwrap();
    git(
        &fixture.root,
        &[
            "update-index",
            "--add",
            "--cacheinfo",
            &format!("160000,{sub_v1},vendor/skill-sub"),
        ],
    )
    .unwrap();
    git(&fixture.root, &["commit", "-m", "chore: track submodule"]).unwrap();

    // Mark an unrelated tracked file with `--assume-unchanged` and modify it locally,
    // plus create a normal change (`RULES.md`) to commit.
    git(
        &fixture.root,
        &["update-index", "--assume-unchanged", "--", "pnpm-lock.yaml"],
    )
    .unwrap();
    fs::write(fixture.root.join("pnpm-lock.yaml"), "hidden local edit\n").unwrap();
    fs::write(fixture.root.join("RULES.md"), "# engineering rules\n").unwrap();

    let store = RepositoryStore::default();
    let snapshot = store.open(&fixture.root).await.unwrap();
    assert_eq!(active(&snapshot).files.len(), 1);
    assert_eq!(active(&snapshot).files[0].path, "RULES.md");

    let (after_commit, landed) = store
        .commit(&commit_request(
            &snapshot,
            &["RULES.md"],
            "docs(engineering): add rules alongside untouched submodule",
        ))
        .await
        .unwrap();
    assert_eq!(
        landed.title,
        "docs(engineering): add rules alongside untouched submodule"
    );
    assert!(active(&after_commit).files.is_empty());
    assert_eq!(
        text(&fixture.root, &["show", "HEAD:RULES.md"]),
        "# engineering rules"
    );
    // Untouched submodule pointer and index entry remain intact byte-for-byte:
    let tree_sub = text(&fixture.root, &["ls-tree", "HEAD", "vendor/skill-sub"]);
    assert!(
        tree_sub.starts_with(&format!("160000 commit {sub_v1}\tvendor/skill-sub")),
        "{tree_sub}"
    );
    let stage_sub = text(
        &fixture.root,
        &["ls-files", "--stage", "--", "vendor/skill-sub"],
    );
    assert!(
        stage_sub.starts_with(&format!("160000 {sub_v1} 0\tvendor/skill-sub")),
        "{stage_sub}"
    );
    // Unrelated `--assume-unchanged` flag and local working-tree edit are preserved:
    let hidden_flag = text(&fixture.root, &["ls-files", "-v", "--", "pnpm-lock.yaml"]);
    assert!(hidden_flag.starts_with("h "), "{hidden_flag}");
    assert_eq!(
        fs::read(fixture.root.join("pnpm-lock.yaml")).unwrap(),
        b"hidden local edit\n"
    );

    // A changed submodule checkout does not invalidate a previously authorized ordinary file.
    fs::write(fixture.root.join("RULES.md"), "# engineering rules v2\n").unwrap();
    let before_sub_dirty = store.open(&fixture.root).await.unwrap();
    fs::write(sub_dir.join("SKILL.md"), "# skill v2\n").unwrap();
    git(&sub_dir, &["commit", "-am", "feat: sub v2"]).unwrap();
    let sub_v2 = text(&sub_dir, &["rev-parse", "HEAD"]);
    let (after_sub_dirty, _) = store
        .commit(&commit_request(
            &before_sub_dirty,
            &["RULES.md"],
            "docs: update rules alongside a changed submodule",
        ))
        .await
        .unwrap();
    let changed = active(&after_sub_dirty);
    assert!(changed.submodule_changes.is_empty());
    assert!(changed.files.iter().any(|file| {
        file.path == "vendor/skill-sub"
            && file.submodule == Some(true)
            && file.range.kind == "unstaged"
    }));
    assert_eq!(text(&sub_dir, &["rev-parse", "HEAD"]), sub_v2);
    assert_eq!(
        text(&fixture.root, &["ls-tree", "HEAD", "vendor/skill-sub"]),
        tree_sub
    );

    // A staged deletion stays in the parent index and leaves the checkout in place.
    git(&sub_dir, &["checkout", &sub_v1]).unwrap();
    fs::write(fixture.root.join("RULES.md"), "# engineering rules v3\n").unwrap();
    let before_sub_rm = store.open(&fixture.root).await.unwrap();
    git(&fixture.root, &["rm", "--cached", "vendor/skill-sub"]).unwrap();
    let (after_sub_rm, _) = store
        .commit(&commit_request(
            &before_sub_rm,
            &["RULES.md"],
            "docs: update rules alongside a staged submodule deletion",
        ))
        .await
        .unwrap();
    assert!(active(&after_sub_rm).files.iter().any(|file| {
        file.path == "vendor/skill-sub" && file.submodule == Some(true) && file.status == "D"
    }));
    assert_eq!(
        text(&fixture.root, &["ls-tree", "HEAD", "vendor/skill-sub"]),
        tree_sub
    );
    assert!(
        text(
            &fixture.root,
            &["ls-files", "--stage", "--", "vendor/skill-sub"]
        )
        .is_empty()
    );
    assert!(sub_dir.join("SKILL.md").is_file());
    let (after_removal, _) = store
        .commit(&commit_request(
            &after_sub_rm,
            &["vendor/skill-sub"],
            "chore: remove vendor pointer",
        ))
        .await
        .unwrap();
    assert!(text(&fixture.root, &["ls-tree", "HEAD", "vendor/skill-sub"]).is_empty());
    assert!(sub_dir.join("SKILL.md").is_file());
    assert_eq!(
        active(&after_removal).submodule_changes,
        ["vendor/skill-sub"]
    );
}
