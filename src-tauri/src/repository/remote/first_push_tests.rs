use super::*;
use crate::repository::smoke::git;
use std::{fs, os::unix::fs::PermissionsExt};

#[tokio::test]
async fn pinned_git_invocation_keeps_the_approved_url_and_runs_the_pre_push_hook() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().join("project");
    let bare = scratch.path().join("remote.git");
    for path in [&root, &bare] {
        fs::create_dir(path).unwrap();
    }
    git(&bare, &["init", "--bare"]).unwrap();
    git(&root, &["init", "-b", "main"]).unwrap();
    git(
        &root,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@picket.invalid",
            "-c",
            "commit.gpgSign=false",
            "commit",
            "--allow-empty",
            "-m",
            "test: seed approved tip",
        ],
    )
    .unwrap();
    let head = git(&root, &["rev-parse", "HEAD"]).unwrap();
    let oid = std::str::from_utf8(&head).unwrap().trim();
    let address = "ssh://git@example.test/team/project=approved.git";
    // These are the settings Git sees after the caller has resolved the approved URL.
    // Neither the changed alias nor URL rewriting should affect this invocation.
    git(
        &root,
        &["remote", "add", "origin", "ssh://git@other.test/other.git"],
    )
    .unwrap();
    for key in ["insteadOf", "pushInsteadOf"] {
        git(
            &root,
            &[
                "config",
                &format!("url.ssh://git@other.test/.{key}"),
                "ssh://git@example.test/",
            ],
        )
        .unwrap();
    }
    let ssh = scratch.path().join("fixture-ssh");
    fs::write(&ssh, format!(
        "#!/bin/sh\n[ \"$1\" = git@example.test ] || exit 2\ncase \"$2\" in\n  git-receive-pack*) exec /usr/bin/git receive-pack '{}' ;;\n  git-upload-pack*) exec /usr/bin/git upload-pack '{}' ;;\nesac\nexit 2\n", bare.display(), bare.display(),
    )).unwrap();
    fs::set_permissions(&ssh, fs::Permissions::from_mode(0o700)).unwrap();
    git(&root, &["config", "core.sshCommand", ssh.to_str().unwrap()]).unwrap();
    git(&root, &["config", "ssh.variant", "simple"]).unwrap();

    let hook_log = scratch.path().join("hook-input");
    fs::create_dir(root.join("hooks")).unwrap();
    git(&root, &["config", "core.hooksPath", "hooks"]).unwrap();
    let hook = root.join("hooks/pre-push");
    fs::write(
        &hook,
        format!(
            "#!/bin/sh\n{{ printf '%s\\n' \"$1\" \"$2\"; /bin/cat; }} > '{}'\nexit 1\n",
            hook_log.display(),
        ),
    )
    .unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o700)).unwrap();
    let reader = GitReader::default();
    let branch = "refs/heads/main";
    let rejected = reader
        .push_at(
            &root,
            PinnedAddress::Confirmed(address),
            "origin",
            branch,
            branch,
            oid,
        )
        .await
        .unwrap();
    assert!(!rejected.success);
    assert_eq!(
        fs::read_to_string(&hook_log).unwrap(),
        format!(
            "origin\n{address}\n{branch} {oid} {branch} {}\n",
            "0".repeat(oid.len())
        )
    );
    assert!(git(&bare, &["rev-parse", "--verify", branch]).is_err());

    // Even if the hook moves the source branch, Git sends only the approved OID.
    let next = git(
        &root,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@picket.invalid",
            "-c",
            "commit.gpgSign=false",
            "commit-tree",
            "HEAD^{tree}",
            "-p",
            oid,
            "-m",
            "test: unapproved successor",
        ],
    )
    .unwrap();
    let next = std::str::from_utf8(&next).unwrap().trim();
    fs::write(&hook, format!(
        "#!/bin/sh\n[ \"$(/usr/bin/git config --get core.hooksPath)\" = hooks ] || exit 3\n/usr/bin/git update-ref refs/heads/main {next}\n",
    )).unwrap();
    let pushed = reader
        .push_at(
            &root,
            PinnedAddress::Confirmed(address),
            "origin",
            branch,
            branch,
            oid,
        )
        .await
        .unwrap();
    assert!(
        pushed.success,
        "{}",
        String::from_utf8_lossy(&pushed.stderr)
    );
    assert_eq!(
        git(&bare, &["rev-parse", "--verify", branch]).unwrap(),
        head
    );
    assert_ne!(git(&root, &["rev-parse", "HEAD"]).unwrap(), head);
    fs::remove_file(hook).unwrap();
    let already_pushed = reader
        .push_at(
            &root,
            PinnedAddress::Confirmed(address),
            "origin",
            branch,
            branch,
            oid,
        )
        .await
        .unwrap();
    assert!(
        already_pushed.success,
        "{}",
        String::from_utf8_lossy(&already_pushed.stderr)
    );
    let found = reader
        .remote_at(&root, address, &["ls-remote", "--refs"], &[branch])
        .await
        .unwrap();
    assert!(found.success);
    assert_eq!(found.bytes, format!("{oid}\t{branch}\n").as_bytes());
    assert_eq!(git(&root, &["remote"]).unwrap(), b"origin\n");
}

#[test]
fn tracks_only_the_configured_ref_and_honors_exclusions() {
    let branch = "refs/heads/feature/pay";
    let custom = "+refs/heads/*:refs/remotes/mirror/snapshots/*\0";
    assert_eq!(
        tracking_destination(branch, custom).as_deref(),
        Some("refs/remotes/mirror/snapshots/feature/pay")
    );
    assert_eq!(
        tracking_destination(branch, &format!("{custom}^refs/heads/feature/*\0")),
        None
    );
    assert_eq!(
        tracking_destination(
            branch,
            &format!("{custom}{branch}:refs/remotes/other/pay\0")
        ),
        None
    );
    assert_eq!(
        tracking_destination(branch, "refs/heads/main:refs/remotes/other/main\0"),
        None
    );
}
