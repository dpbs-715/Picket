use super::*;

const FIRST: &str = "vendor/first";
const SECOND: &str = "vendor/second";

fn next_version(root: &Path, path: &str, content: &str) -> String {
    let checkout = root.join(path);
    fs::write(checkout.join("skill.md"), content).unwrap();
    git(&checkout, &["commit", "-am", "test: update child"]).unwrap();
    text(&checkout, &["rev-parse", "HEAD"])
}

fn fixture_with_gitlinks() -> (Fixture, String) {
    let fixture = Fixture::new().unwrap();
    let origin = tempfile::tempdir().unwrap();
    git(origin.path(), &["init", "-b", "main"]).unwrap();
    git(
        origin.path(),
        &["config", "user.name", "Picket Submodule Test"],
    )
    .unwrap();
    git(
        origin.path(),
        &["config", "user.email", "submodule@picket.invalid"],
    )
    .unwrap();
    fs::write(origin.path().join("skill.md"), "base\n").unwrap();
    git(origin.path(), &["add", "--", "skill.md"]).unwrap();
    git(origin.path(), &["commit", "-m", "test: initial version"]).unwrap();
    let base = text(origin.path(), &["rev-parse", "HEAD"]);
    for path in [FIRST, SECOND] {
        git(
            &fixture.root,
            &[
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                "--",
                origin.path().to_str().unwrap(),
                path,
            ],
        )
        .unwrap();
        let checkout = fixture.root.join(path);
        git(&checkout, &["config", "user.name", "Picket Submodule Test"]).unwrap();
        git(
            &checkout,
            &["config", "user.email", "submodule@picket.invalid"],
        )
        .unwrap();
    }
    git(
        &fixture.root,
        &[
            "commit",
            "--only",
            "-m",
            "test: track submodules",
            "--",
            ".gitmodules",
            FIRST,
            SECOND,
        ],
    )
    .unwrap();
    (fixture, base)
}

#[tokio::test]
async fn unstaged_gitlink_is_frozen_and_only_the_selected_parent_pointer_is_committed() {
    let (fixture, base) = fixture_with_gitlinks();
    let root = &fixture.root;
    let first = root.join(FIRST);
    let v2 = next_version(root, FIRST, "only the pointer belongs in the parent diff\n");
    let second_oid = next_version(root, SECOND, "second local version\n");
    let mut metadata = fs::read(root.join(".gitmodules")).unwrap();
    metadata.extend_from_slice(b"# Unselected staged metadata draft\n");
    fs::write(root.join(".gitmodules"), metadata).unwrap();
    git(root, &["add", "--", ".gitmodules"]).unwrap();
    git(root, &["config", "diff.submodule", "diff"]).unwrap();
    git(root, &["config", "diff.ignoreSubmodules", "all"]).unwrap();
    let head_before = text(root, &["rev-parse", "HEAD"]);
    let index_before = fs::read(root.join(".git/index")).unwrap();
    let unselected = [
        "ls-files",
        "--stage",
        "-z",
        "--",
        ".gitmodules",
        SECOND,
        "part.txt",
    ];
    let unselected_before = git(root, &unselected).unwrap();
    let draft_before = fs::read(root.join("part.txt")).unwrap();

    let store = RepositoryStore::default();
    let before = store.open(root).await.unwrap();
    assert!(active(&before).submodule_changes.is_empty());
    assert_eq!(
        active(&before)
            .files
            .iter()
            .filter(|file| file.submodule == Some(true) && file.range.kind == "unstaged")
            .count(),
        2
    );
    let request = commit_request(&before, &[FIRST], "test: update the first pointer");
    let frozen = store
        .extract_cpush_scope(&request.target, &request.selections, request.locale)
        .await
        .unwrap();
    let patch = frozen.files[0].patch.as_deref().unwrap();
    assert!(patch.contains(&format!("-Subproject commit {base}")));
    assert!(patch.contains(&format!("+Subproject commit {v2}")));
    assert!(!patch.contains("only the pointer belongs"));
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index_before);

    // Porcelain still says .M SC.., but the selected commit is no longer checked out.
    let v3 = next_version(root, FIRST, "new checkout after selection\n");
    let stale = store.commit(&request).await.unwrap_err();
    assert_eq!(stale.code, crate::error::AppErrorCode::CommitScopeChanged);
    assert_eq!(text(root, &["rev-parse", "HEAD"]), head_before);
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index_before);

    let refreshed = store.open(root).await.unwrap();
    let (after, _) = store
        .commit(&commit_request(
            &refreshed,
            &[FIRST],
            "test: record the new pointer",
        ))
        .await
        .unwrap();
    assert_eq!(
        text(
            root,
            &["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"]
        ),
        FIRST
    );
    assert_eq!(text(root, &["rev-parse", &format!("HEAD:{FIRST}")]), v3);
    assert_eq!(text(root, &["rev-parse", &format!("HEAD:{SECOND}")]), base);
    assert_eq!(git(root, &unselected).unwrap(), unselected_before);
    assert_eq!(fs::read(root.join("part.txt")).unwrap(), draft_before);
    assert_eq!(text(&first, &["rev-parse", "HEAD"]), v3);
    assert_eq!(
        fs::read(first.join("skill.md")).unwrap(),
        b"new checkout after selection\n"
    );
    assert_eq!(text(&root.join(SECOND), &["rev-parse", "HEAD"]), second_oid);
    assert!(
        active(&after)
            .files
            .iter()
            .all(|change| change.path != FIRST)
    );
    assert!(
        active(&after)
            .files
            .iter()
            .any(|change| change.path == SECOND && change.submodule == Some(true))
    );
}

#[tokio::test]
async fn dirty_child_files_are_read_only_and_a_staged_gitlink_keeps_precedence() {
    let (fixture, _) = fixture_with_gitlinks();
    let root = &fixture.root;
    let checkout = root.join(FIRST);
    let staged_version = next_version(root, FIRST, "to be staged later\n");
    fs::write(checkout.join("untracked.txt"), "uncommitted child file\n").unwrap();
    let store = RepositoryStore::default();
    let dirty = store.open(root).await.unwrap();
    assert!(!active(&dirty).files.iter().any(|file| file.path == FIRST));
    assert_eq!(active(&dirty).submodule_changes, [FIRST]);

    git(root, &["add", "--", FIRST]).unwrap();
    let later_version = next_version(root, FIRST, "new checkout after staging\n");
    let partial = store.open(root).await.unwrap();
    assert!(active(&partial).files.iter().any(|file| file.path == FIRST
        && file.submodule == Some(true)
        && file.range.kind == "partial"));
    store
        .commit(&commit_request(
            &partial,
            &[FIRST],
            "test: commit the staged pointer only",
        ))
        .await
        .unwrap();
    assert_eq!(
        text(root, &["rev-parse", &format!("HEAD:{FIRST}")]),
        staged_version
    );
    assert_eq!(text(&checkout, &["rev-parse", "HEAD"]), later_version);
    assert_eq!(
        fs::read(checkout.join("untracked.txt")).unwrap(),
        b"uncommitted child file\n"
    );
}
