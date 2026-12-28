use super::*;
use crate::repository::types::{BranchAction, BranchRequest};

fn add_remote(root: &Path, name: &str) -> PathBuf {
    let target = root.parent().unwrap().join(format!("{name}.git"));
    fs::create_dir(&target).unwrap();
    git(&target, &["init", "--bare", "-b", "test"]).unwrap();
    git(root, &["remote", "add", name, target.to_str().unwrap()]).unwrap();
    // Use the fixture's path, not its alias; sending the seed must not fetch/update local tracking refs.
    git(
        root,
        &["push", target.to_str().unwrap(), "HEAD:refs/heads/test"],
    )
    .unwrap();
    target
}

fn publish(root: &Path) -> PathBuf {
    let remote = add_remote(root, "origin");
    let publisher = root.parent().unwrap().join("publisher");
    git(
        root,
        &[
            "clone",
            remote.to_str().unwrap(),
            publisher.to_str().unwrap(),
        ],
    )
    .unwrap();
    git(&publisher, &["switch", "-c", "feat/incoming"]).unwrap();
    fs::write(publisher.join("incoming"), "from the bare remote\n").unwrap();
    git(&publisher, &["add", "--", "incoming"]).unwrap();
    git(
        &publisher,
        &[
            "-c",
            "user.name=Picket Test",
            "-c",
            "user.email=test@picket.invalid",
            "commit",
            "-m",
            "test: incoming",
        ],
    )
    .unwrap();
    git(&publisher, &["tag", "dont-fetch"]).unwrap();
    git(
        &publisher,
        &["push", "origin", "feat/incoming", "refs/tags/dont-fetch"],
    )
    .unwrap();
    publisher
}

fn remote_tip(snapshot: &RepositorySnapshot) -> BranchTip {
    let reference = snapshot
        .repository
        .remote_branches
        .iter()
        .find(|item| item.name == "origin/feat/incoming")
        .unwrap();
    BranchTip {
        name: reference.name.clone(),
        head: reference.head.clone().unwrap(),
    }
}

fn fetch() -> LocalGitOperation {
    LocalGitOperation::FetchRemote {
        remote: "origin".into(),
    }
}

#[tokio::test]
async fn fetch_only_updates_tracking_branches_and_checks_the_configured_scope() {
    let (_folder, root) = fixture();
    let publisher = publish(&root);
    add_remote(&root, "mirror");
    git(&root, &["update-ref", "refs/remotes/origin/keep", "HEAD"]).unwrap();
    git(&root, &["config", "fetch.prune", "true"]).unwrap();
    git(&root, &["config", "remote.origin.tagOpt", "--tags"]).unwrap();
    fs::write(root.join("draft"), "staged\nsecond\n").unwrap();
    git(&root, &["add", "--", "draft"]).unwrap();
    fs::write(root.join("draft"), "staged\nunstaged\n").unwrap();
    fs::write(
        root.join(".git/FETCH_HEAD"),
        "preserve previous fetch record\n",
    )
    .unwrap();
    let index = fs::read(root.join(".git/index")).unwrap();
    let original = text(&root, &["rev-parse", "HEAD"]);
    let store = RepositoryStore::default();
    let before = store.open(&root).await.unwrap();
    assert!(
        before
            .repository
            .remotes
            .as_ref()
            .unwrap()
            .contains(&"origin".into())
    );
    assert!(
        !before
            .repository
            .remote_branches
            .iter()
            .any(|branch| branch.remote == "mirror")
    );
    assert!(
        apply(
            &store,
            &before,
            "unknown-fetch",
            LocalGitOperation::FetchRemote {
                remote: "not-configured".into()
            }
        )
        .await
        .is_err()
    );

    git(
        &root,
        &[
            "config",
            "remote.origin.fetch",
            "+refs/heads/*:refs/heads/*",
        ],
    )
    .unwrap();
    let rejected = apply(&store, &before, "unsafe-fetch", fetch())
        .await
        .err()
        .unwrap();
    assert!(rejected.message.contains("fetch mapping"));
    assert_eq!(
        text(
            &root,
            &["for-each-ref", "--format=%(refname)", "refs/heads"]
        ),
        "refs/heads/test"
    );
    git(
        &root,
        &[
            "config",
            "remote.origin.fetch",
            "+refs/heads/*:refs/remotes/origin/*",
        ],
    )
    .unwrap();
    git(
        &root,
        &[
            "symbolic-ref",
            "refs/remotes/origin/unsafe-alias",
            "refs/heads/test",
        ],
    )
    .unwrap();
    assert!(
        apply(&store, &before, "unsafe-alias", fetch())
            .await
            .is_err()
    );
    git(
        &root,
        &[
            "symbolic-ref",
            "--delete",
            "refs/remotes/origin/unsafe-alias",
        ],
    )
    .unwrap();

    let fetched = apply(&store, &before, "fetch-origin", fetch())
        .await
        .unwrap();
    assert_eq!(
        remote_tip(&fetched.snapshot).head,
        text(&publisher, &["rev-parse", "HEAD"])
    );
    assert!(
        fetched
            .snapshot
            .repository
            .remote_branches
            .iter()
            .any(|branch| branch.name == "origin/keep")
    );
    assert!(
        !fetched
            .snapshot
            .repository
            .remote_branches
            .iter()
            .any(|branch| branch.remote == "mirror")
    );
    assert_eq!(text(&root, &["tag", "--list"]), "");
    assert_eq!(text(&root, &["rev-parse", "HEAD"]), original);
    assert_eq!(
        fs::read(root.join(".git/FETCH_HEAD")).unwrap(),
        b"preserve previous fetch record\n"
    );
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
    assert_eq!(fs::read(root.join("draft")).unwrap(), b"staged\nunstaged\n");
}

#[tokio::test]
async fn create_workspace_and_merge_use_the_exact_remote_tip_offline() {
    let (_folder, root) = fixture();
    publish(&root);
    let origin = root.parent().unwrap().join("origin.git");
    git(&root, &["branch", "feat/incoming"]).unwrap();
    let store = RepositoryStore::default();
    let opened = store.open(&root).await.unwrap();
    let snapshot = apply(&store, &opened, "fetch-before-use", fetch())
        .await
        .unwrap()
        .snapshot;
    let remote = remote_tip(&snapshot);
    let original = text(&root, &["rev-parse", "HEAD"]);
    // If any of these local operations tries to fetch, the remote is now unreachable.
    fs::rename(&origin, origin.with_extension("offline")).unwrap();
    let checkout_target = request(&snapshot, "checkout-collision", fetch());
    let refused = store
        .change_branch(&BranchRequest {
            action: BranchAction::CheckoutRemoteBranch,
            branch: remote.name.clone(),
            branch_token: checkout_target.branch_token,
            locale: LanguageKind::En,
            target: checkout_target.target,
            request_id: "checkout-collision".into(),
        })
        .await
        .unwrap_err();
    assert!(
        refused.contains("does not track") && text(&root, &["branch", "--show-current"]) == "test"
    );
    let made_branch = apply(
        &store,
        &snapshot,
        "create-remote-branch",
        LocalGitOperation::CreateBranch {
            name: "review/remote".into(),
            start: LocalBranchStart::RemoteBranch {
                tip: remote.clone(),
            },
            checkout: false,
        },
    )
    .await
    .unwrap()
    .snapshot;
    assert_eq!(tip(&made_branch, "review/remote").head, remote.head);
    assert_eq!(text(&root, &["rev-parse", "feat/incoming"]), original);

    let target = request(&made_branch, "parent", fetch()).target;
    let parent = store
        .select_worktree_parent(&target, root.parent().unwrap(), LanguageKind::En)
        .await
        .unwrap();
    let created = apply(
        &store,
        &made_branch,
        "worktree-remote",
        LocalGitOperation::CreateWorktree {
            branch: WorktreeBranch::New {
                name: "review/worktree".into(),
                start: LocalBranchStart::RemoteBranch {
                    tip: remote.clone(),
                },
            },
            parent_id: parent.id,
            folder: "remote-review".into(),
        },
    )
    .await
    .unwrap();
    let sibling = root.parent().unwrap().join("remote-review");
    assert_ne!(
        created.snapshot.active_worktree_id,
        made_branch.active_worktree_id
    );
    assert_eq!(text(&sibling, &["rev-parse", "HEAD"]), remote.head);
    assert!(!root.join("incoming").exists());

    let updated = store.open(&root).await.unwrap();
    git(
        &root,
        &["update-ref", "refs/remotes/origin/feat/incoming", &original],
    )
    .unwrap();
    let stale = apply(
        &store,
        &updated,
        "stale-remote",
        LocalGitOperation::MergeRemoteBranch {
            source: remote.clone(),
        },
    )
    .await
    .err()
    .unwrap();
    assert!(stale.message.contains("selected branch has changed"));
    git(
        &root,
        &[
            "update-ref",
            "refs/remotes/origin/feat/incoming",
            &remote.head,
        ],
    )
    .unwrap();
    let fresh = store.open(&root).await.unwrap();
    let result = apply(
        &store,
        &fresh,
        "merge-cached-remote",
        LocalGitOperation::MergeRemoteBranch {
            source: remote.clone(),
        },
    )
    .await
    .unwrap();
    assert_eq!(result.outcome, LocalGitOutcome::FastForwarded);
    assert_eq!(text(&root, &["rev-parse", "HEAD"]), remote.head);
    assert_eq!(text(&root, &["rev-parse", "feat/incoming"]), original);
    assert_eq!(
        text(&sibling, &["branch", "--show-current"]),
        "review/worktree"
    );
}

#[tokio::test]
async fn branch_list_fetch_requires_a_single_remote_or_the_current_upstream_remote() {
    let (_folder, root) = fixture();
    let publisher = publish(&root);
    let head = text(&root, &["rev-parse", "HEAD"]);
    let store = RepositoryStore::default();
    let opened = store.open(&root).await.unwrap();
    let list = |remote: &str| {
        serde_json::from_value::<LocalGitOperation>(serde_json::json!({
            "kind": "fetchBranchList", "remote": remote
        }))
        .unwrap()
    };
    let single = apply(&store, &opened, "single", list("origin"))
        .await
        .unwrap()
        .snapshot;
    assert_eq!(
        remote_tip(&single).head,
        text(&publisher, &["rev-parse", "HEAD"])
    );
    add_remote(&root, "mirror");
    let untracked = store.open(&root).await.unwrap();
    assert!(
        apply(&store, &untracked, "ambiguous", list("origin"))
            .await
            .is_err()
    );
    git(&root, &["branch", "--set-upstream-to=origin/test"]).unwrap();
    let tracked = store.open(&root).await.unwrap();
    assert!(
        apply(&store, &tracked, "wrong", list("mirror"))
            .await
            .is_err()
    );
    git(&publisher, &["push", "origin", "HEAD:feat/new"]).unwrap();
    let refreshed = apply(&store, &tracked, "tracked", list("origin"))
        .await
        .unwrap()
        .snapshot;
    assert!(
        refreshed
            .repository
            .remote_branches
            .iter()
            .any(|b| b.name == "origin/feat/new")
    );
    assert!(
        !refreshed
            .repository
            .remote_branches
            .iter()
            .any(|b| b.remote == "mirror")
    );
    assert_eq!(text(&root, &["rev-parse", "HEAD"]), head);
    assert!(text(&root, &["tag", "--list"]).is_empty());
}

#[tokio::test]
async fn activation_fetch_only_advances_the_current_tracking_ref_and_reports_offline_status() {
    use crate::repository::types::Remote;
    let (_folder, root) = fixture();
    let publisher = publish(&root);
    add_remote(&root, "mirror");
    git(&root, &["fetch", "origin", "test"]).unwrap();
    git(&root, &["branch", "--set-upstream-to=origin/test"]).unwrap();
    git(&root, &["branch", "-m", "local-name"]).unwrap();
    git(&publisher, &["push", "origin", "HEAD:test"]).unwrap();
    fs::write(root.join("draft"), "staged\nsecond\n").unwrap();
    git(&root, &["add", "--", "draft"]).unwrap();
    fs::write(root.join("draft"), "staged\nunstaged\n").unwrap();
    let index = fs::read(root.join(".git/index")).unwrap();
    let head = text(&root, &["rev-parse", "HEAD"]);
    let store = RepositoryStore::default();
    let opened = store.open(&root).await.unwrap();
    let activation = |upstream: &str| {
        serde_json::from_value::<LocalGitOperation>(serde_json::json!({
            "kind":"fetchUpstream", "upstream":upstream
        }))
        .unwrap()
    };
    assert!(
        apply(&store, &opened, "wrong", activation("mirror/test"))
            .await
            .is_err()
    );
    git(
        &root,
        &["config", "--add", "remote.origin.fetch", "^refs/heads/te*"],
    )
    .unwrap();
    assert!(
        apply(&store, &opened, "excluded", activation("origin/test"))
            .await
            .is_err()
    );
    assert_eq!(text(&root, &["rev-parse", "origin/test"]), head);
    git(
        &root,
        &["config", "--unset-all", "remote.origin.fetch", "^\\^"],
    )
    .unwrap();
    let fresh = apply(&store, &opened, "activate", activation("origin/test"))
        .await
        .unwrap()
        .snapshot;
    assert!(matches!(
        fresh.worktrees[0].remote,
        Remote::Tracked {
            ahead: 0,
            behind: 1,
            local_only: false,
            ..
        }
    ));
    assert_eq!(
        text(
            &root,
            &["for-each-ref", "--format=%(refname)", "refs/remotes"]
        ),
        "refs/remotes/origin/test"
    );
    assert_eq!(text(&root, &["rev-parse", "HEAD"]), head);
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
    assert_eq!(fs::read(root.join("draft")).unwrap(), b"staged\nunstaged\n");
    assert!(
        apply(&store, &opened, "stale", activation("origin/test"))
            .await
            .is_err()
    );
    let mut sibling = store
        .branch_upstream_spec(&root, "local-name")
        .await
        .unwrap()
        .unwrap();
    sibling.remote_branch = "another".into();
    assert!(!store.is_upstream_verified(&fresh.repository.id, &sibling));
    let remote = root.parent().unwrap().join("origin.git");
    fs::rename(&remote, remote.with_extension("offline")).unwrap();
    assert!(
        apply(&store, &fresh, "offline", activation("origin/test"))
            .await
            .is_err()
    );
    let offline = store
        .refresh(&request(&fresh, "read", fetch()).target)
        .await
        .unwrap();
    assert!(matches!(
        offline.worktrees[0].remote,
        Remote::Tracked {
            behind: 1,
            local_only: true,
            ..
        }
    ));
}

async fn accept_candidate(_: String) -> Result<()> {
    Ok(())
}

#[tokio::test]
async fn upstream_fast_forward_only_updates_the_exact_verified_branch() {
    let (_folder, root) = fixture();
    let publisher = publish(&root);
    git(&root, &["fetch", "origin", "test"]).unwrap();
    git(&root, &["branch", "--set-upstream-to=origin/test"]).unwrap();
    let base = text(&root, &["rev-parse", "HEAD"]);
    let incoming = text(&publisher, &["rev-parse", "HEAD"]);
    let store = RepositoryStore::default();
    let snapshot = store.open(&root).await.unwrap();
    let req = request(&snapshot, "ff-only", fetch());
    let address_hash = store
        .remote_address_hash(&req.target, "origin", LanguageKind::En)
        .await;
    let update = || UpstreamUpdate {
        request_id: &req.request_id,
        target: &req.target,
        metadata_id: &req.git_metadata_id,
        branch: "test",
        head: &base,
        address_hash: address_hash.as_deref(),
        remote: "origin",
        required_commits: vec![&incoming],
    };
    let sync =
        || store.fast_forward_upstream(update(), LanguageKind::En, || true, accept_candidate);
    assert!(
        matches!(sync().await, Err(FastForwardError::Skipped(reason))
        if reason.contains("Could not verify every submission commit"))
    );
    git(&publisher, &["push", "origin", "HEAD:test"]).unwrap();
    fs::write(root.join("draft"), "not submitted\n").unwrap();
    assert!(
        matches!(sync().await, Err(FastForwardError::Skipped(reason))
        if reason.contains("outside Local Keep"))
    );
    assert_eq!(text(&root, &["rev-parse", "@{u}"]), base);
    fs::write(root.join("draft"), "base\nsecond\n").unwrap();
    fs::write(root.join("incoming"), "a kept draft\n").unwrap();
    store
        .set_local_keep(&req.target, &["incoming".into()], true, LanguageKind::En)
        .await
        .unwrap();
    assert!(
        matches!(sync().await, Err(FastForwardError::Skipped(reason))
        if reason.contains("also changes incoming"))
    );
    assert_eq!(
        fs::read_to_string(root.join("incoming")).unwrap(),
        "a kept draft\n"
    );
    fs::remove_file(root.join("incoming")).unwrap();
    let active = std::sync::atomic::AtomicUsize::new(0);
    assert!(
        store
            .fast_forward_upstream(
                update(),
                LanguageKind::En,
                || active.fetch_add(1, std::sync::atomic::Ordering::SeqCst) < 2,
                accept_candidate
            )
            .await
            .is_err()
    );
    let blocked = store
        .fast_forward_upstream(
            update(),
            LanguageKind::En,
            || true,
            |target| {
                assert_eq!(target, incoming);
                std::future::ready(Err("cannot save candidate".into()))
            },
        )
        .await;
    assert!(
        matches!(blocked, Err(FastForwardError::Failed(reason)) if reason == "cannot save candidate")
    );
    assert_eq!(text(&root, &["rev-parse", "HEAD"]), base);
    let changed = store
        .fast_forward_upstream(
            update(),
            LanguageKind::En,
            || true,
            |_| {
                fs::write(root.join("draft"), "late edit").unwrap();
                std::future::ready(Ok(()))
            },
        )
        .await;
    assert!(matches!(changed, Err(FastForwardError::Skipped(_))));
    assert_eq!(text(&root, &["rev-parse", "HEAD"]), base);
    assert_eq!(fs::read(root.join("draft")).unwrap(), b"late edit");
    fs::write(root.join("draft"), "base\nsecond\n").unwrap();

    // Git itself rejects the merge after all preconditions have passed. Only
    // an unchanged checkout can turn that nonzero exit into a confirmed failure.
    let saved = std::sync::atomic::AtomicBool::new(false);
    let lock = root.join(".git/index.lock");
    let rejected = store
        .fast_forward_upstream(
            update(),
            LanguageKind::En,
            || {
                if saved.load(std::sync::atomic::Ordering::SeqCst) {
                    fs::write(&lock, "busy").unwrap();
                }
                true
            },
            |_| {
                saved.store(true, std::sync::atomic::Ordering::SeqCst);
                std::future::ready(Ok(()))
            },
        )
        .await;
    assert!(
        matches!(rejected, Err(FastForwardError::Failed(_))),
        "{rejected:?}"
    );
    assert_eq!(text(&root, &["rev-parse", "HEAD"]), base);
    assert!(!root.join("incoming").exists());
    fs::remove_file(lock).unwrap();
    assert_eq!(sync().await.unwrap(), incoming);
    assert_eq!(text(&root, &["rev-parse", "HEAD"]), incoming);
    assert_eq!(text(&root, &["branch", "--show-current"]), "test");
    assert_eq!(text(&root, &["branch", "-r"]), "  origin/test");
    assert!(text(&root, &["tag"]).is_empty());
    assert!(
        matches!(sync().await, Err(FastForwardError::Skipped(reason))
        if reason.contains("branch has changed"))
    );
    let current = UpstreamUpdate {
        head: &incoming,
        ..update()
    };
    assert_eq!(
        store
            .fast_forward_upstream(
                current,
                LanguageKind::En,
                || true,
                |_| async { panic!("a branch already at the target requires no write checkpoint") }
            )
            .await
            .unwrap(),
        incoming
    );
}

#[tokio::test]
async fn upstream_fast_forward_refuses_divergence_and_missing_or_deleted_upstream() {
    let (_folder, root) = fixture();
    let publisher = publish(&root);
    git(&root, &["commit", "--allow-empty", "-m", "local only"]).unwrap();
    let local = text(&root, &["rev-parse", "HEAD"]);
    let incoming = text(&publisher, &["rev-parse", "HEAD"]);
    git(&publisher, &["push", "origin", "HEAD:test"]).unwrap();
    let store = RepositoryStore::default();
    let snapshot = store.open(&root).await.unwrap();
    let req = request(&snapshot, "diverged", fetch());
    let address_hash = store
        .remote_address_hash(&req.target, "origin", LanguageKind::En)
        .await;
    let sync = || {
        store.fast_forward_upstream(
            UpstreamUpdate {
                request_id: &req.request_id,
                target: &req.target,
                metadata_id: &req.git_metadata_id,
                branch: "test",
                head: &local,
                address_hash: address_hash.as_deref(),
                remote: "origin",
                required_commits: vec![&incoming],
            },
            LanguageKind::En,
            || true,
            accept_candidate,
        )
    };
    assert!(
        matches!(sync().await, Err(FastForwardError::Skipped(reason))
        if reason.contains("no matching upstream"))
    );
    git(&root, &["fetch", "origin", "test"]).unwrap();
    git(&root, &["branch", "--set-upstream-to=origin/test"]).unwrap();
    assert!(
        matches!(sync().await, Err(FastForwardError::Skipped(reason))
        if reason.contains("No commits were rebased"))
    );
    let remote = root.parent().unwrap().join("origin.git");
    git(&remote, &["update-ref", "-d", "refs/heads/test"]).unwrap();
    assert!(matches!(sync().await, Err(FastForwardError::Failed(reason))
        if reason.contains("Could not fetch")));
    assert_eq!(text(&root, &["rev-parse", "HEAD"]), local);
    assert_eq!(text(&root, &["rev-parse", "@{u}"]), incoming);
    assert!(!root.join("incoming").exists());
}
