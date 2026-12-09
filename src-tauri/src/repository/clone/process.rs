//! Fixed Git commands for cloning into a private staging directory. Never forward raw Git output.

use super::types::{ClonePhase, CloneProgress};
use crate::process_group::ProcessGroupKillGuard;
use crate::repository::runner::GitReader;
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
    sync::watch,
    time::timeout,
};

const GIT_IDLE_LIMIT: Duration = Duration::from_secs(120);
const EXIT_GRACE: Duration = Duration::from_secs(2);
const MAX_FRAME: usize = 512;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum CloneProcessError {
    Cancelled,
    TimedOut,
    Access,
    Failed,
}

fn git(root: &Path) -> Command {
    let mut command = Command::new("/usr/bin/git");
    crate::git_env::strip_git_overrides(&mut command, false);
    command
        .current_dir(root)
        .args([
            "--no-pager",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.protectHFS=true",
            "-c",
            "submodule.recurse=false",
        ])
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ASKPASS", "/usr/bin/false")
        .env("LC_ALL", "C");
    command
}

pub(super) fn clone_command(
    root: &Path,
    reader: &GitReader,
    address: &str,
    marker: &str,
) -> Command {
    let mut command = git(root);
    command
        .env("GIT_ALLOW_PROTOCOL", "https:ssh")
        .env_remove("GIT_SSL_NO_VERIFY")
        .env(
            "GIT_SSH_COMMAND",
            "/usr/bin/ssh -o BatchMode=yes -o StrictHostKeyChecking=yes",
        )
        .args([
            "-c",
            "http.followRedirects=false",
            "clone",
            "--progress",
            "--no-checkout",
            "--no-recurse-submodules",
            "--template=",
            "--origin",
            "origin",
            "--",
            marker,
            "checkout",
        ]);
    // Git expands the one-use URL once. Ambient insteadOf rules for the real address cannot redirect this clone.
    let mut config = vec![(format!("url.{address}.insteadOf"), marker)];
    if address
        .get(..8)
        .is_some_and(|scheme| scheme.eq_ignore_ascii_case("https://"))
    {
        config.extend([
            (format!("http.{address}.sslVerify"), "true"),
            (format!("http.{address}.followRedirects"), "false"),
        ]);
    }
    reader.apply_config(&mut command, &config);
    command
}

pub(super) fn checkout_command(root: &Path, reader: &GitReader) -> Command {
    let mut command = git(root);
    reader.apply_config(&mut command, &[]);
    command.args(["read-tree", "-v", "--reset", "-u", "HEAD"]);
    command
}

pub(super) async fn run(
    mut command: Command,
    cancelled: &mut watch::Receiver<bool>,
    mut report: impl FnMut(CloneProgress) + Send,
) -> Result<(), CloneProcessError> {
    if *cancelled.borrow() {
        return Err(CloneProcessError::Cancelled);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    let mut child = command.spawn().map_err(|_| CloneProcessError::Failed)?;
    let mut group = ProcessGroupKillGuard::new(child.id());
    let stderr = child.stderr.take().ok_or(CloneProcessError::Failed)?;
    let outcome = {
        let output = read_progress(stderr, &mut report);
        tokio::pin!(output);
        let collect = async {
            let (status, access_failed) = tokio::select! {
                result = child.wait() => (
                    result.map_err(|_| CloneProcessError::Failed)?,
                    timeout(EXIT_GRACE, &mut output).await.map_err(|_| CloneProcessError::TimedOut)??,
                ),
                result = &mut output => {
                    let access_failed = result?;
                    let status = timeout(GIT_IDLE_LIMIT, child.wait()).await
                        .map_err(|_| CloneProcessError::TimedOut)?.map_err(|_| CloneProcessError::Failed)?;
                    (status, access_failed)
                }
            };
            if status.success() {
                Ok(())
            } else if access_failed {
                Err(CloneProcessError::Access)
            } else {
                Err(CloneProcessError::Failed)
            }
        };
        tokio::select! {
            biased;
            _ = cancelled.wait_for(|requested| *requested) => Err(CloneProcessError::Cancelled),
            result = collect => result,
        }
    };
    match outcome {
        Ok(()) => group.disarm(),
        Err(_) => {
            group.kill();
            let _ = child.start_kill();
            let _ = timeout(EXIT_GRACE, child.wait()).await;
        }
    }
    outcome
}

fn git_progress(line: &str) -> Option<CloneProgress> {
    let (label, percent) = line.split_once(':')?;
    let phase = match label {
        "Receiving objects" => ClonePhase::Receiving,
        "Resolving deltas" => ClonePhase::Resolving,
        "Updating files" | "Checking out files" => ClonePhase::CheckingOut,
        _ => return None,
    };
    let percent: u8 = percent
        .trim_start()
        .split_once('%')?
        .0
        .trim()
        .parse()
        .ok()?;
    (percent <= 100).then_some(CloneProgress {
        phase,
        percent: Some(percent),
    })
}

async fn read_progress(
    mut stream: impl AsyncRead + Unpin,
    report: &mut impl FnMut(CloneProgress),
) -> Result<bool, CloneProcessError> {
    let mut input = [0; 4096];
    let mut frame = Vec::with_capacity(MAX_FRAME);
    let mut previous: Option<CloneProgress> = None;
    let mut access_failed = false;
    let mut accept = |frame: &[u8]| {
        let line = String::from_utf8_lossy(frame);
        if let Some(progress) = git_progress(&line) {
            if previous.is_none_or(|last| {
                progress.phase > last.phase
                    || (progress.phase == last.phase && progress.percent > last.percent)
            }) {
                previous = Some(progress);
                report(progress);
            }
        } else {
            let line = line.to_ascii_lowercase();
            access_failed |= [
                "authentication failed",
                "permission denied",
                "could not read username",
                "host key verification failed",
                "certificate problem",
                "returned error: 401",
                "returned error: 403",
            ]
            .iter()
            .any(|message| line.contains(message));
        }
    };
    loop {
        let size = timeout(GIT_IDLE_LIMIT, stream.read(&mut input))
            .await
            .map_err(|_| CloneProcessError::TimedOut)?
            .map_err(|_| CloneProcessError::Failed)?;
        if size == 0 {
            accept(&frame);
            break;
        }
        for &byte in &input[..size] {
            if matches!(byte, b'\r' | b'\n') {
                if !frame.is_empty() {
                    accept(&frame);
                    frame.clear();
                }
            } else if frame.len() < MAX_FRAME {
                frame.push(byte);
            }
        }
    }
    Ok(access_failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn progress_is_bounded_ordered_and_does_not_forward_remote_messages() {
        let text = b"remote: Receiving objects: 15%\nReceiving objects:  13% (1/8)\rReceiving objects:  13% (1/8)\rReceiving objects: 100% (8/8)\nResolving deltas: 100%\nReceiving objects: 75%\nfatal: Authentication failed for an unreported address";
        let mut events = Vec::new();
        assert!(
            read_progress(&text[..], &mut |event| events.push(event))
                .await
                .unwrap()
        );
        assert_eq!(
            events
                .iter()
                .map(|event| (event.phase, event.percent.unwrap()))
                .collect::<Vec<_>>(),
            [
                (ClonePhase::Receiving, 13),
                (ClonePhase::Receiving, 100),
                (ClonePhase::Resolving, 100)
            ]
        );
    }

    #[tokio::test]
    async fn cancellation_reaps_a_process_with_descendants_holding_stderr() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "/bin/sleep 30 & wait"]);
        let (cancel, mut cancelled) = watch::channel(false);
        let result = tokio::join!(run(command, &mut cancelled, |_| {}), async {
            tokio::time::sleep(Duration::from_millis(100)).await;
            cancel.send_replace(true);
        });
        assert_eq!(result.0, Err(CloneProcessError::Cancelled));
    }
}
