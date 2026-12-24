mod stage;

use crate::{
    command_output::{CaptureError, capture_command_output, stream_command_stdout},
    error::{AppError, AppErrorCode},
    i18n::{self, LanguageKind},
};
pub(super) use stage::StageSnapshot;
use std::{
    path::Path,
    process::Stdio,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};
use thiserror::Error;
use tokio::{
    process::Command,
    sync::{Notify, mpsc, watch},
};

#[derive(Debug, Error)]
pub enum GitExecError {
    #[error("{0}")]
    ShuttingDown(String),
    #[error("{0}")]
    Timeout(String),
    #[error("{0}")]
    ExternalFilterBlocked(String),
    #[error("{0}")]
    OutputTooLarge(String),
    #[error("{0}")]
    SpawnFailed(String),
    #[error("{0}")]
    NonUtf8Output(String),
    #[error("{0}")]
    CommandFailed(String),
}

impl From<GitExecError> for String {
    fn from(value: GitExecError) -> Self {
        value.to_string()
    }
}

impl From<GitExecError> for AppError {
    fn from(value: GitExecError) -> Self {
        match value {
            GitExecError::ShuttingDown(msg) => AppError::repository(AppErrorCode::RepoBusy, msg),
            GitExecError::Timeout(msg) => {
                AppError::git(AppErrorCode::GitFailed, msg).with_retryable(true)
            }
            GitExecError::ExternalFilterBlocked(msg) => {
                AppError::git(AppErrorCode::CommitExternalFilterBlocked, msg)
            }
            GitExecError::OutputTooLarge(msg)
            | GitExecError::SpawnFailed(msg)
            | GitExecError::NonUtf8Output(msg)
            | GitExecError::CommandFailed(msg) => AppError::git(AppErrorCode::GitFailed, msg),
        }
    }
}

/// Explicit form addresses are restricted to HTTPS/SSH. Git-configured
/// destinations retain the same transport policy as an ordinary named push.
#[derive(Clone, Copy)]
pub(super) enum PinnedAddress<'a> {
    Confirmed(&'a str),
    Configured(&'a str),
}

enum ExecutionMode<'a> {
    Read,
    StageSnapshot(mpsc::Sender<Vec<u8>>),
    Write,
    Hook,
    Remote,
    BackgroundFetch,
    PinnedRemote {
        name: &'a str,
        marker: &'a str,
        address: PinnedAddress<'a>,
        pre_push: Option<PinnedPrePush<'a>>,
    },
}
#[derive(Clone, Copy)]
struct PinnedPrePush<'a> {
    hooks_dir: &'a str,
    remote: &'a str,
    branch_ref: &'a str,
    destination_ref: &'a str,
    oid: &'a str,
}

const OUTPUT_LIMIT: u64 = 16 * 1024 * 1024;
#[derive(Clone)]
pub struct GitReader {
    inner: Arc<Inner>,
    filter_settings: Vec<(String, &'static str)>,
    locale: LanguageKind,
}
struct Inner {
    cancelled: watch::Sender<bool>,
    active: AtomicUsize,
    finished: Notify,
    #[cfg(test)]
    status_reads: AtomicUsize,
}
impl Default for GitReader {
    fn default() -> Self {
        Self {
            filter_settings: Vec::new(),
            locale: LanguageKind::En,
            inner: Arc::new(Inner {
                cancelled: watch::channel(false).0,
                active: AtomicUsize::new(0),
                finished: Notify::new(),
                #[cfg(test)]
                status_reads: AtomicUsize::new(0),
            }),
        }
    }
}
struct Active(Arc<Inner>);
impl Drop for Active {
    fn drop(&mut self) {
        self.0.active.fetch_sub(1, Ordering::SeqCst);
        self.0.finished.notify_waiters();
    }
}
pub struct GitOutput {
    pub success: bool,
    pub code: Option<i32>,
    pub bytes: Vec<u8>,
    pub stderr: Vec<u8>,
}

impl GitOutput {
    pub(super) fn is_not_repository(&self) -> bool {
        // The runner uses LC_ALL=C; other Git failures can also exit 128.
        self.code == Some(128) && self.stderr.starts_with(b"fatal: not a git repository (")
    }
}

impl GitReader {
    pub fn with_locale(&self, locale: LanguageKind) -> Self {
        let mut cloned = self.clone();
        cloned.locale = locale;
        cloned
    }
    pub fn cancelled(&self) -> bool {
        *self.inner.cancelled.borrow()
    }

    #[cfg(test)]
    pub(super) fn status_reads(&self) -> usize {
        self.inner.status_reads.load(Ordering::Relaxed)
    }

    pub(super) fn apply_config(&self, command: &mut Command, extra: &[(String, &str)]) {
        command.env(
            "GIT_CONFIG_COUNT",
            (self.filter_settings.len() + extra.len()).to_string(),
        );
        for (i, (key, value)) in self.filter_settings.iter().chain(extra).enumerate() {
            command.env(format!("GIT_CONFIG_KEY_{i}"), key);
            command.env(format!("GIT_CONFIG_VALUE_{i}"), value);
        }
    }
    pub fn has_blocked_filters(&self) -> bool {
        !self.filter_settings.is_empty()
    }
    pub async fn shutdown(&self) {
        self.inner.cancelled.send_replace(true);
        loop {
            let notified = self.inner.finished.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.inner.active.load(Ordering::SeqCst) == 0 {
                return;
            }
            notified.await;
        }
    }
    // Preserve Git's attribute handling. If a conversion would actually need
    // an external cleaner, Git must fail instead of diffing unconverted bytes.
    pub async fn for_worktree(&self, root: &Path) -> Result<Self, String> {
        self.block_filters(root, false).await
    }
    pub async fn for_checkout(&self, root: &Path) -> Result<Self, String> {
        self.block_filters(root, true).await
    }
    async fn block_filters(&self, root: &Path, checkout: bool) -> Result<Self, String> {
        let pattern = if checkout {
            r"^filter\..*\.(clean|smudge|process)$"
        } else {
            r"^filter\..*\.(clean|process)$"
        };
        let output = self
            .run(
                root,
                &[
                    "config",
                    "--null",
                    "--name-only",
                    "--get-regexp",
                    pattern,
                    ".+",
                ],
            )
            .await?;
        if output.code == Some(1) {
            return Ok(self.clone());
        }
        if !output.success {
            return Err("Cannot inspect Git filter configuration; stopped reading".into());
        }
        let mut drivers = std::collections::BTreeSet::new();
        for key in output
            .bytes
            .split(|byte| *byte == 0)
            .filter(|key| !key.is_empty())
        {
            let key =
                std::str::from_utf8(key).map_err(|_| "Git filter driver name is not UTF-8")?;
            let (driver, _) = key
                .rsplit_once('.')
                .ok_or("Cannot parse Git filter driver name")?;
            drivers.insert(driver);
        }
        let mut reader = self.clone();
        for driver in drivers {
            reader.filter_settings.extend([
                (format!("{driver}.clean"), ""),
                (format!("{driver}.process"), ""),
                (format!("{driver}.required"), "true"),
            ]);
            if checkout {
                reader
                    .filter_settings
                    .push((format!("{driver}.smudge"), ""));
            }
        }
        Ok(reader)
    }
    pub async fn run_typed(&self, root: &Path, args: &[&str]) -> Result<GitOutput, GitExecError> {
        self.execute(root, args, ExecutionMode::Read, None, None)
            .await
    }
    pub async fn run(&self, root: &Path, args: &[&str]) -> Result<GitOutput, String> {
        self.run_typed(root, args).await.map_err(Into::into)
    }
    pub async fn run_with_input(
        &self,
        root: &Path,
        args: &[&str],
        input: &[u8],
    ) -> Result<GitOutput, String> {
        self.execute(root, args, ExecutionMode::Read, None, Some(input))
            .await
            .map_err(Into::into)
    }
    pub async fn run_with_index(
        &self,
        root: &Path,
        args: &[&str],
        index: &Path,
        input: Option<&[u8]>,
    ) -> Result<GitOutput, String> {
        self.execute(root, args, ExecutionMode::Read, Some(index), input)
            .await
            .map_err(Into::into)
    }
    // Repository write coordinators call these runners only after their safety checks.
    // Unlike reads, writes and hooks must not override the user's hooksPath.
    pub(super) async fn write_typed(
        &self,
        root: &Path,
        args: &[&str],
    ) -> Result<GitOutput, GitExecError> {
        self.execute(root, args, ExecutionMode::Write, None, None)
            .await
    }
    pub async fn write(&self, root: &Path, args: &[&str]) -> Result<GitOutput, String> {
        self.write_typed(root, args).await.map_err(Into::into)
    }
    pub async fn write_with(
        &self,
        root: &Path,
        args: &[&str],
        index: Option<&Path>,
        input: Option<&[u8]>,
    ) -> Result<GitOutput, String> {
        self.execute(root, args, ExecutionMode::Write, index, input)
            .await
            .map_err(Into::into)
    }
    pub async fn run_hook(
        &self,
        root: &Path,
        args: &[&str],
        index: Option<&Path>,
    ) -> Result<GitOutput, String> {
        self.execute(root, args, ExecutionMode::Hook, index, None)
            .await
            .map_err(Into::into)
    }
    pub async fn remote(&self, root: &Path, args: &[&str]) -> Result<GitOutput, String> {
        self.execute(root, args, ExecutionMode::Remote, None, None)
            .await
            .map_err(Into::into)
    }
    pub(super) async fn background_fetch(
        &self,
        root: &Path,
        args: &[&str],
    ) -> Result<GitOutput, String> {
        self.execute(root, args, ExecutionMode::BackgroundFetch, None, None)
            .await
            .map_err(Into::into)
    }
    /// Use the approved address in this invocation, without re-reading a mutable remote alias.
    /// Git expands the one-use URL marker once. An explicit push URL also skips pushInsteadOf.
    /// Neither the on-disk remote nor an insteadOf rule for the real address can redirect it.
    pub(super) async fn remote_at(
        &self,
        root: &Path,
        address: &str,
        command: &[&str],
        refs: &[&str],
    ) -> Result<GitOutput, String> {
        self.run_at(root, PinnedAddress::Confirmed(address), command, refs, None)
            .await
    }

    pub(super) async fn push_at(
        &self,
        root: &Path,
        address: PinnedAddress<'_>,
        remote: &str,
        branch_ref: &str,
        destination_ref: &str,
        oid: &str,
    ) -> Result<GitOutput, String> {
        use std::{fs, os::unix::fs::PermissionsExt};
        let unavailable =
            |_| i18n::repository::remote_push_hook_unavailable(self.locale).to_owned();
        let hooks = tempfile::tempdir().map_err(unavailable)?;
        let hook = hooks.path().join("pre-push");
        fs::write(&hook, include_str!("remote/pinned_pre_push.sh")).map_err(unavailable)?;
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o700)).map_err(unavailable)?;
        let hooks_dir = hooks.path().to_str().ok_or_else(|| {
            i18n::repository::remote_push_hook_unavailable(self.locale).to_owned()
        })?;
        let refspec = format!("{oid}:{destination_ref}");
        self.run_at(
            root,
            address,
            &[
                "push",
                "--porcelain",
                "--recurse-submodules=no",
                "--no-follow-tags",
            ],
            &[&refspec],
            Some(PinnedPrePush {
                hooks_dir,
                remote,
                branch_ref,
                destination_ref,
                oid,
            }),
        )
        .await
    }

    async fn run_at(
        &self,
        root: &Path,
        address: PinnedAddress<'_>,
        command: &[&str],
        refs: &[&str],
        pre_push: Option<PinnedPrePush<'_>>,
    ) -> Result<GitOutput, String> {
        let mut nonce = [0; 16];
        rustls::crypto::ring::default_provider()
            .secure_random
            .fill(&mut nonce)
            .map_err(|_| "Cannot create a temporary Git destination")?;
        let name = format!("picket-pinned-{}", super::hash(nonce));
        let marker = format!("{name}://");
        let mut args = command.to_vec();
        args.extend(["--", &name]);
        args.extend_from_slice(refs);
        self.execute(
            root,
            &args,
            ExecutionMode::PinnedRemote {
                name: &name,
                marker: &marker,
                address,
                pre_push,
            },
            None,
            None,
        )
        .await
        .map_err(Into::into)
    }

    async fn execute(
        &self,
        root: &Path,
        args: &[&str],
        mode: ExecutionMode<'_>,
        index: Option<&Path>,
        input: Option<&[u8]>,
    ) -> Result<GitOutput, GitExecError> {
        let locale = self.locale;
        self.inner.active.fetch_add(1, Ordering::SeqCst);
        let _active = Active(self.inner.clone());
        let mut cancelled = self.inner.cancelled.subscribe();
        if *cancelled.borrow() {
            return Err(GitExecError::ShuttingDown(
                i18n::repository::repo_shutting_down_error(locale).into(),
            ));
        }
        #[cfg(test)]
        if args == super::parse::WORKTREE_STATUS_ARGS {
            self.inner.status_reads.fetch_add(1, Ordering::Relaxed);
        }
        let mut command = Command::new("/usr/bin/git");
        command
            .current_dir(root)
            .args([
                "--no-pager",
                "--no-optional-locks",
                "-c",
                "core.fsmonitor=false",
                "-c",
                "color.ui=false",
                "-c",
                "status.renames=true",
            ])
            .stdin(if input.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let is_read = matches!(mode, ExecutionMode::Read | ExecutionMode::StageSnapshot(_));
        if is_read {
            command.args(["-c", "core.hooksPath=/dev/null"]);
        }
        let allow_protocol = match mode {
            ExecutionMode::Remote
            | ExecutionMode::BackgroundFetch
            | ExecutionMode::PinnedRemote {
                address: PinnedAddress::Configured(_),
                ..
            } => "file:https:http:ssh:git",
            ExecutionMode::PinnedRemote {
                address: PinnedAddress::Confirmed(_),
                ..
            } => "https:ssh",
            _ => "",
        };
        let is_remote = !allow_protocol.is_empty();
        // Keep the user's credentials, SSH configuration, and hooks. Do not inherit
        // caller-controlled repository, index, or Git config overrides.
        crate::git_env::strip_git_overrides(&mut command, is_remote);
        if !matches!(mode, ExecutionMode::Hook) {
            let mut pinned = Vec::new();
            if let ExecutionMode::PinnedRemote {
                name,
                marker,
                address: PinnedAddress::Confirmed(address) | PinnedAddress::Configured(address),
                pre_push,
            } = mode
            {
                pinned.extend([
                    (format!("remote.{name}.url"), marker),
                    (format!("remote.{name}.pushurl"), marker),
                    (format!("url.{address}.insteadOf"), marker),
                ]);
                if let Some(hook) = pre_push {
                    pinned.push(("core.hooksPath".into(), hook.hooks_dir));
                    command
                        .env("PICKET_PUSH_REMOTE", hook.remote)
                        .env("PICKET_PUSH_BRANCH_REF", hook.branch_ref)
                        .env("PICKET_PUSH_DESTINATION_REF", hook.destination_ref)
                        .env("PICKET_PUSH_OID", hook.oid)
                        .env("PICKET_PUSH_ADDRESS", address);
                }
            }
            self.apply_config(&mut command, &pinned);
            command.env("LC_ALL", "C").env("GIT_LITERAL_PATHSPECS", "1");
        }
        if let Some(index) = index {
            command.env("GIT_INDEX_FILE", index);
        }
        let timeout_secs = if matches!(mode, ExecutionMode::BackgroundFetch) {
            // A focus change must not start a sign-in flow or hold up manual writes
            // for the full interactive network timeout.
            command
                .args(["-c", "credential.interactive=false"])
                .env("GIT_ASKPASS", "/usr/bin/false")
                .env("SSH_ASKPASS_REQUIRE", "never")
                .env("SSH_ASKPASS", "/usr/bin/false")
                .env("GCM_INTERACTIVE", "never");
            5
        } else if is_remote {
            30
        } else {
            15
        };
        // Use `GIT_NO_LAZY_FETCH=1` instead of the Git 2.45+ `--no-lazy-fetch` CLI flag so
        // Apple Git 2.39.x on macOS 14/15 never aborts with exit code 129 (`unknown option`),
        // while `GIT_ALLOW_PROTOCOL=""` also blocks promisor fetches on older Git releases.
        command
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_ALLOW_PROTOCOL", allow_protocol)
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_EDITOR", ":");
        command.args(args);
        let deadline = Duration::from_secs(timeout_secs);
        let cancel = async {
            let _ = cancelled.changed().await;
        };
        let output = match mode {
            ExecutionMode::StageSnapshot(sink) => {
                stream_command_stdout(command, sink, OUTPUT_LIMIT + 1, deadline, cancel).await
            }
            _ => capture_command_output(command, input, OUTPUT_LIMIT + 1, deadline, cancel).await,
        }
        .map_err(|error| match error {
            CaptureError::Spawn(_) => GitExecError::SpawnFailed(
                "Cannot start /usr/bin/git; verify that Xcode Command Line Tools are installed".into(),
            ),
            CaptureError::Wait(_) => GitExecError::CommandFailed(
                "Git process exited unexpectedly; refresh to verify live status".into(),
            ),
            CaptureError::TimedOut | CaptureError::DrainTimedOut => GitExecError::Timeout(
                format!("Git command timed out ({error}); refresh to verify live status (writes are never retried automatically)"),
            ),
            CaptureError::Cancelled => GitExecError::ShuttingDown(
                i18n::repository::repo_shutting_down_error(locale).into(),
            ),
        })?;
        let status = output.status;
        let bytes = output
            .stdout
            .map_err(|_| GitExecError::CommandFailed("Cannot read Git stdout".into()))?;
        let stderr = output
            .stderr
            .map_err(|_| GitExecError::CommandFailed("Cannot read Git stderr".into()))?;
        if status.success() && output.stdin.is_err() {
            return Err(GitExecError::CommandFailed(
                "Failed to write complete Git stdin; operation did not complete".into(),
            ));
        }
        if bytes.len() as u64 > OUTPUT_LIMIT || stderr.len() as u64 > OUTPUT_LIMIT {
            return Err(GitExecError::OutputTooLarge(
                "Repository status output is too large; incomplete results were not loaded".into(),
            ));
        }
        if !status.success() && stderr.windows(12).any(|part| part == b"clean filter") {
            return Err(GitExecError::ExternalFilterBlocked(if is_read {
                i18n::repository::runner_external_filter_read_error(locale).into()
            } else {
                i18n::repository::runner_external_filter_write_error(locale).into()
            }));
        }
        Ok(GitOutput {
            success: status.success(),
            code: status.code(),
            bytes,
            stderr,
        })
    }
    pub async fn bytes(&self, root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
        let output = self.run_typed(root, args).await.map_err(String::from)?;
        if !output.success {
            return Err(format!(
                "Git {} read failed; check that the repository is accessible (draft and selection were preserved)",
                args.first().unwrap_or(&"status")
            ));
        }
        Ok(output.bytes)
    }
    pub async fn text(&self, root: &Path, args: &[&str]) -> Result<String, String> {
        let bytes = self.bytes(root, args).await?;
        let mut text = String::from_utf8(bytes)
            .map_err(|_| {
                GitExecError::NonUtf8Output(
                    i18n::repository::parse_non_utf8_path_error(self.locale).to_string(),
                )
            })
            .map_err(String::from)?;
        if text.ends_with('\n') {
            text.pop();
        }
        Ok(text)
    }
}
