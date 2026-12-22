use super::*;

const FILE: &str = "routes.ts";
const BASE: &str = "import layout\n\nconst routes = [\n  existing,\n]\n";
const DRAFT: &str =
    "import layout\nimport newPage\n\nconst routes = [\n  existing,\n  newPage,\n]\n";
const UPSTREAM: &str = "import layout\n\nconst routes = [\n  remotePage,\n  existing,\n]\n";
const SUBMITTED: &str = "import layout\nimport newPage\n\nconst routes = [\n  remotePage,\n  existing,\n  newPage,\n]\n";

fn diverged_checkout(upstream: &str) -> (TempDir, PathBuf) {
    let (tmp, bare, repo) = setup_repo_with_bare_remote();
    fs::write(repo.join(FILE), BASE).unwrap();
    git(&repo, &["add", "--", FILE]);
    git(&repo, &["commit", "-m", "Add existing routes"]);
    git(&repo, &["push", "origin", "main"]);
    let peer = tmp.path().join("peer");
    git(
        &repo,
        &["clone", bare.to_str().unwrap(), peer.to_str().unwrap()],
    );
    fs::write(peer.join(FILE), upstream).unwrap();
    git(&peer, &["commit", "-am", "Remote update"]);
    git(&peer, &["push", "origin", "main"]);
    git(&repo, &["fetch", "origin", "main"]);
    (tmp, repo)
}

#[tokio::test]
async fn promotion_transfers_selected_delta_without_changing_original_snapshot() {
    for partial in [false, true] {
        let (tmp, repo) = diverged_checkout(UPSTREAM);
        fs::write(repo.join(FILE), DRAFT).unwrap();
        if partial {
            git(&repo, &["add", "--", FILE]);
            fs::write(repo.join(FILE), format!("{DRAFT}// private draft\n")).unwrap();
        }
        let snap = RepositoryStore::default().open(&repo).await.unwrap();
        let original = fs::read(repo.join(FILE)).unwrap();
        let index = fs::read(repo.join(".git/index")).unwrap();
        let created = create_isolated_submit_worktree(
            tmp.path(),
            &snap.repository.id,
            &repo,
            "g",
            "feature",
            "origin/main",
            false,
            &snap.worktrees[0].files,
            no_insertion_expected,
            async |_| Ok(()),
        )
        .await
        .unwrap();
        let isolated = Path::new(&created.worktree_path);
        assert_eq!(fs::read_to_string(isolated.join(FILE)).unwrap(), SUBMITTED);
        assert_eq!(fs::read(repo.join(FILE)).unwrap(), original);
        assert_eq!(fs::read(repo.join(".git/index")).unwrap(), index);
        let commit = commit_in_isolated_worktree(
            isolated,
            &created.transferred_paths,
            "Feature",
            true,
            Some("origin"),
        )
        .await
        .unwrap();
        git(isolated, &["push", "origin", "HEAD:main"]);
        let group = SubmitGroupCheckpoint {
            group_id: created.group_id,
            branch: Some(commit.branch),
            remote: Some("origin".into()),
            base_ref: Some(created.base_ref),
            verified_head_sha: Some(commit.oid),
            pr_url: Some("https://example.test/merge/1".into()),
            pr_state: Some("merged".into()),
            preflight_snapshots: created.preflight_snapshots,
            ..Default::default()
        };
        let result = cleanup_verified_submit_duplicates(
            &repo,
            "main",
            &created.original_head,
            &[group],
            Some("main"),
            &Default::default(),
        )
        .await
        .unwrap();
        if partial {
            assert_eq!(result.retained_paths[0].path, FILE);
            assert_eq!(fs::read(repo.join(FILE)).unwrap(), original);
            assert_eq!(fs::read(repo.join(".git/index")).unwrap(), index);
        } else {
            assert_eq!(result.cleaned_paths, [FILE]);
            assert_eq!(fs::read_to_string(repo.join(FILE)).unwrap(), BASE);
            assert_eq!(
                fs::read(Path::new(&result.backup_dir.unwrap()).join("worktree/entry-0000.file"))
                    .unwrap(),
                original
            );
        }
    }
}

#[tokio::test]
async fn promotion_stops_overlapping_replacements_before_creating_a_worktree() {
    let (tmp, repo) = diverged_checkout(&BASE.replace("existing", "remote"));
    let draft = BASE.replace("existing", "mine");
    fs::write(repo.join(FILE), &draft).unwrap();
    let snap = RepositoryStore::default().open(&repo).await.unwrap();
    let result = create_isolated_submit_worktree(
        tmp.path(),
        &snap.repository.id,
        &repo,
        "g",
        "feature",
        "origin/main",
        false,
        &snap.worktrees[0].files,
        no_insertion_expected,
        async |_| Ok(()),
    )
    .await;
    assert!(result.unwrap_err().contains(FILE));
    assert!(git(&repo, &["branch", "--list", "feature"]).is_empty());
    assert_eq!(fs::read_to_string(repo.join(FILE)).unwrap(), draft);
}
