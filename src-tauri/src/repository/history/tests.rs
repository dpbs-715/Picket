use super::{types::*, *};
use crate::{
    i18n::LanguageKind,
    repository::{
        editor::EditorLauncher,
        smoke::git,
        types::{EditorKind, ReadTarget},
    },
};
use std::{fs, os::unix::fs::PermissionsExt, path::Path};

const EN: LanguageKind = LanguageKind::En;

fn exec(root: &Path, args: &[&str]) -> String {
    String::from_utf8(git(root, args).unwrap())
        .unwrap()
        .trim()
        .into()
}

fn init() -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    exec(root.path(), &["init", "-b", "main"]);
    exec(root.path(), &["config", "user.name", "History Test"]);
    exec(
        root.path(),
        &["config", "user.email", "history@example.invalid"],
    );
    root
}

async fn open(root: &Path) -> (RepositoryStore, ReadTarget) {
    let store = RepositoryStore::default();
    let snapshot = store.open(root).await.unwrap();
    let tree = snapshot
        .worktrees
        .iter()
        .find(|tree| tree.worktree_id == snapshot.active_worktree_id)
        .unwrap();
    (
        store,
        ReadTarget {
            repository_id: tree.repository_id.clone(),
            worktree_id: tree.worktree_id.clone(),
            session_id: "history-test".into(),
            scope_version: tree.status_version.clone(),
        },
    )
}

fn list(target: &ReadTarget, scope: GitHistoryScope, query: &str) -> GitHistoryListRequest {
    GitHistoryListRequest {
        request_id: "history-list".into(),
        target: target.clone(),
        scope,
        query: query.into(),
        offset: 0,
        snapshot_id: None,
        locale: EN,
    }
}

fn commit(root: &Path, subject: &str, body: &str) -> String {
    exec(root, &["add", "--", "."]);
    exec(
        root,
        &["commit", "--allow-empty", "-m", subject, "-m", body],
    );
    exec(root, &["rev-parse", "HEAD"])
}

#[tokio::test]
async fn reads_real_merge_parents_branch_scopes_refs_search_and_first_parent_files() {
    let directory = init();
    let root = directory.path();
    fs::write(root.join("original.txt"), "before\n").unwrap();
    let initial = commit(root, "Initial commit", "Original text");
    exec(root, &["checkout", "-b", "topic"]);
    fs::write(root.join("topic\nfile.txt"), "topic content\n").unwrap();
    let side = commit(root, "Topic feature", "Literal [feature] marker");
    exec(root, &["checkout", "main"]);
    fs::write(root.join("original.txt"), "main change\n").unwrap();
    let main_parent = commit(root, "Main feature", "A new baseline");
    exec(root, &["merge", "--no-ff", "topic", "-m", "Merge topic"]);
    let merge = exec(root, &["rev-parse", "HEAD"]);
    exec(root, &["tag", "-a", "v1", "-m", "First version"]);
    exec(
        root,
        &["update-ref", "refs/remotes/origin/main", &main_parent],
    );
    exec(
        root,
        &[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/main",
        ],
    );
    let (store, target) = open(root).await;

    let page = store
        .list_git_history(list(&target, GitHistoryScope::Head, ""))
        .await
        .unwrap();
    assert_eq!(page.head_oid.as_deref(), Some(merge.as_str()));
    assert_eq!(page.head_ref.as_deref(), Some("refs/heads/main"));
    assert_eq!(page.commits.len(), 4);
    assert_eq!(page.commits[0].parents, [main_parent.clone(), side.clone()]);
    assert_eq!(page.commits.last().unwrap().oid, initial);
    assert!(
        page.refs
            .iter()
            .any(|reference| reference.name == "v1" && reference.oid == merge)
    );
    assert!(
        page.refs
            .iter()
            .all(|reference| reference.name != "origin/HEAD")
    );
    let scope = || GitHistoryScope::Branch {
        name: "refs/heads/topic".into(),
    };
    let topic = store
        .list_git_history(list(&target, scope(), ""))
        .await
        .unwrap();
    assert_eq!(
        topic
            .commits
            .iter()
            .map(|commit| &commit.oid)
            .collect::<Vec<_>>(),
        [&side, &initial]
    );
    let origin_main = store
        .list_git_history(list(
            &target,
            GitHistoryScope::Branch {
                name: "refs/remotes/origin/main".into(),
            },
            "",
        ))
        .await
        .unwrap();
    assert_eq!(
        origin_main
            .commits
            .iter()
            .map(|commit| &commit.oid)
            .collect::<Vec<_>>(),
        [&main_parent, &initial]
    );
    let literal = store
        .list_git_history(list(&target, GitHistoryScope::Head, "[FEATURE]"))
        .await
        .unwrap();
    assert_eq!(literal.commits.len(), 1);
    assert_eq!(literal.commits[0].oid, side);
    let by_hash = store
        .list_git_history(list(&target, scope(), &side[..10]))
        .await
        .unwrap();
    assert_eq!(by_hash.commits[0].oid, side);
    assert!(
        store
            .list_git_history(list(&target, scope(), &main_parent))
            .await
            .unwrap()
            .commits
            .is_empty()
    );
    assert!(
        store
            .list_git_history(list(
                &target,
                GitHistoryScope::Branch {
                    name: "HEAD~1".into()
                },
                ""
            ))
            .await
            .is_err()
    );

    let detail = store
        .git_history_detail(GitHistoryDetailRequest {
            request_id: "merge-detail".into(),
            target: target.clone(),
            oid: merge.clone(),
            locale: EN,
        })
        .await
        .unwrap();
    assert_eq!(
        detail.comparison_parent.as_deref(),
        Some(main_parent.as_str())
    );
    assert_eq!(detail.files.len(), 1);
    assert_eq!(detail.files[0].path, "topic\nfile.txt");
    assert_eq!(detail.files[0].status, "A");
    assert_eq!(exec(root, &["rev-parse", "HEAD"]), merge);
}

#[tokio::test]
async fn supports_unborn_head_and_rejects_page_drift_after_history_moves() {
    let directory = init();
    let root = directory.path();
    let (store, target) = open(root).await;
    let empty = store
        .list_git_history(list(&target, GitHistoryScope::Head, ""))
        .await
        .unwrap();
    assert!(empty.head_oid.is_none() && empty.commits.is_empty());
    assert_eq!(empty.head_ref.as_deref(), Some("refs/heads/main"));
    for index in 0..PAGE_SIZE + 2 {
        commit(root, &format!("Commit {index}"), "Page fixture");
    }
    let first = store
        .list_git_history(list(&target, GitHistoryScope::Head, ""))
        .await
        .unwrap();
    assert_eq!(first.commits.len(), PAGE_SIZE);
    let next = || GitHistoryListRequest {
        offset: first.next_offset.unwrap(),
        snapshot_id: Some(first.snapshot_id.clone()),
        ..list(&target, GitHistoryScope::Head, "")
    };
    let second = store.list_git_history(next()).await.unwrap();
    assert_eq!(second.commits.len(), 2);
    assert_eq!(
        first.commits.last().unwrap().parents,
        [second.commits[0].oid.clone()]
    );
    assert!(second.next_offset.is_none());
    commit(root, "New entry", "Changes the snapshot");
    assert_eq!(
        store.list_git_history(next()).await.unwrap_err(),
        copy::history_changed(EN)
    );

    exec(root, &["checkout", "--detach", "HEAD~1"]);
    let detached = store
        .list_git_history(list(&target, GitHistoryScope::Head, ""))
        .await
        .unwrap();
    assert!(detached.head_ref.is_none());
    assert_eq!(detached.head_oid.as_ref(), Some(&first.commits[0].oid));
}

#[tokio::test]
async fn opens_two_read_only_historical_snapshots_and_never_edits_index_or_drafts() {
    let directory = init();
    let root = directory.path();
    fs::write(root.join("old.txt"), "only committed content\n").unwrap();
    let parent = commit(root, "Add file", "Also tests root changes");
    exec(root, &["mv", "--", "old.txt", "new name.txt"]);
    let rename = commit(root, "Rename file", "Keep the blob");
    fs::write(root.join("new name.txt"), "staged draft\n").unwrap();
    exec(root, &["add", "--", "new name.txt"]);
    fs::write(root.join("new name.txt"), "unstaged draft\n").unwrap();
    let index = fs::read(root.join(".git/index")).unwrap();
    let (store, target) = open(root).await;
    let root_detail = store
        .git_history_detail(GitHistoryDetailRequest {
            request_id: "root-detail".into(),
            target: target.clone(),
            oid: parent,
            locale: EN,
        })
        .await
        .unwrap();
    assert_eq!(root_detail.files[0].status, "A");
    assert!(root_detail.comparison_parent.is_none());
    let renamed = store
        .git_history_detail(GitHistoryDetailRequest {
            request_id: "rename-detail".into(),
            target: target.clone(),
            oid: rename.clone(),
            locale: EN,
        })
        .await
        .unwrap();
    assert_eq!(renamed.files[0].previous_path.as_deref(), Some("old.txt"));

    let cli = tempfile::tempdir().unwrap();
    let output = cli.path().join("args");
    let executable = cli.path().join("code");
    fs::write(
        &executable,
        format!(
            "#!/bin/sh\nprintf '%s\\0' \"$@\" > '{}'\n",
            output.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
    let launcher = EditorLauncher::with_search_dirs(vec![cli.path().to_path_buf()]);
    let request = OpenGitHistoryDiffRequest {
        request_id: "history-diff".into(),
        target: target.clone(),
        oid: rename.clone(),
        path: "new name.txt".into(),
        editor: EditorKind::Vscode,
        locale: EN,
    };
    store
        .open_git_history_diff(&launcher, &request)
        .await
        .unwrap();
    let args = fs::read_to_string(output).unwrap();
    let args: Vec<_> = args.trim_end_matches('\0').split('\0').collect();
    assert_eq!(args[0], "--diff");
    assert!(args[1].ends_with("/old.txt") && args[2].ends_with("/new name.txt"));
    for path in &args[1..] {
        assert_eq!(
            fs::read_to_string(path).unwrap(),
            "only committed content\n"
        );
        assert_eq!(
            fs::metadata(path).unwrap().permissions().mode() & 0o777,
            0o444
        );
    }
    let wrong = OpenGitHistoryDiffRequest {
        path: "secret.txt".into(),
        ..request
    };
    assert!(
        store
            .open_git_history_diff(&launcher, &wrong)
            .await
            .is_err()
    );
    assert_eq!(exec(root, &["rev-parse", "HEAD"]), rename);
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
    assert_eq!(
        fs::read_to_string(root.join("new name.txt")).unwrap(),
        "unstaged draft\n"
    );
    launcher.cleanup().unwrap();
    assert!(args[1..].iter().all(|path| !Path::new(path).exists()));
}
