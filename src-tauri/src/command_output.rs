//! Bounded capture for short-lived commands with piped output (not managed Run services).

#[cfg(target_os = "macos")]
mod process_session;

use std::{io, process::ExitStatus, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::timeout,
};

const EXIT_DRAIN_GRACE: Duration = Duration::from_secs(1);
const KILL_REAP_GRACE: Duration = Duration::from_secs(1);

pub(crate) struct CommandOutput {
    pub status: ExitStatus,
    pub stdin: io::Result<()>,
    pub stdout: io::Result<Vec<u8>>,
    pub stderr: io::Result<Vec<u8>>,
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum CaptureError {
    #[error("could not start process: {0}")]
    Spawn(io::Error),
    #[error("could not wait for process: {0}")]
    Wait(io::Error),
    #[error("process did not report complete output before the deadline")]
    TimedOut,
    #[error("process exited but its input/output pipes did not close")]
    DrainTimedOut,
    #[error("process capture was cancelled")]
    Cancelled,
}

pub(crate) fn capture_command_output<'a>(
    command: Command,
    input: Option<&'a [u8]>,
    output_limit: u64,
    deadline: Duration,
    cancel: impl Future<Output = ()> + Send + 'a,
) -> impl Future<Output = Result<CommandOutput, CaptureError>> + Send + 'a {
    // Keep pipe and process state off the stack of deeply nested Git workflows.
    Box::pin(capture(
        command,
        input,
        output_limit,
        deadline,
        cancel,
        CaptureScope::Child,
    ))
}

#[cfg(target_os = "macos")]
pub(crate) fn capture_isolated_session_output<'a>(
    mut command: Command,
    input: Option<&'a [u8]>,
    output_limit: u64,
    deadline: Duration,
) -> impl Future<Output = Result<CommandOutput, CaptureError>> + Send + 'a {
    process_session::configure(&mut command);
    Box::pin(capture(
        command,
        input,
        output_limit,
        deadline,
        std::future::pending(),
        CaptureScope::Session,
    ))
}

#[derive(Clone, Copy)]
enum CaptureScope {
    Child,
    #[cfg(target_os = "macos")]
    Session,
}

async fn capture(
    mut command: Command,
    input: Option<&[u8]>,
    output_limit: u64,
    deadline: Duration,
    cancel: impl Future<Output = ()>,
    scope: CaptureScope,
) -> Result<CommandOutput, CaptureError> {
    // Ordinary commands retain their existing child-only behavior. Isolated shell
    // commands also reap their session when this future is cancelled or completes.
    let mut child = command
        .kill_on_drop(true)
        .spawn()
        .map_err(CaptureError::Spawn)?;
    let _session = match scope {
        CaptureScope::Child => None,
        #[cfg(target_os = "macos")]
        CaptureScope::Session => child.id().map(process_session::ProcessSession::new),
    };
    #[cfg(not(target_os = "macos"))]
    let _: Option<()> = _session;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stdin = child.stdin.take();
    let write = async move {
        match (stdin, input) {
            (Some(mut stdin), Some(input)) => {
                stdin.write_all(input).await?;
                stdin.shutdown().await
            }
            (None, Some(_)) => Err(io::Error::other("stdin is unavailable")),
            _ => Ok(()),
        }
    };
    let io = async {
        tokio::join!(
            write,
            read_capped(stdout, output_limit),
            read_capped(stderr, output_limit)
        )
    };
    let mut child_exited = false;
    let collect = async {
        tokio::pin!(io);
        let (status, (stdin, stdout, stderr)) = tokio::select! {
            biased;
            status = child.wait() => {
                let status = status.map_err(CaptureError::Wait)?;
                child_exited = true;
                let captured = timeout(EXIT_DRAIN_GRACE, &mut io)
                    .await
                    .map_err(|_| CaptureError::DrainTimedOut)?;
                (status, captured)
            }
            captured = &mut io => {
                let status = child.wait().await.map_err(CaptureError::Wait)?;
                (status, captured)
            }
        };
        Ok(CommandOutput {
            status,
            stdin,
            stdout,
            stderr,
        })
    };
    let result = tokio::select! {
        biased;
        _ = cancel => Err(CaptureError::Cancelled),
        result = timeout(deadline, collect) => match result {
            Ok(result) => result,
            Err(_) if child_exited => Err(CaptureError::DrainTimedOut),
            Err(_) => Err(CaptureError::TimedOut),
        },
    };
    // Pipe futures have dropped. Keep graceful shutdown from returning before a live
    // direct child has had a bounded chance to be killed and reaped.
    if result.is_err() && !child_exited {
        let _ = child.start_kill();
        let _ = timeout(KILL_REAP_GRACE, child.wait()).await;
    }
    result
}

async fn read_capped(stream: Option<impl AsyncRead + Unpin>, limit: u64) -> io::Result<Vec<u8>> {
    let stream = stream.ok_or_else(|| io::Error::other("output pipe is unavailable"))?;
    let mut bytes = Vec::new();
    stream.take(limit).read_to_end(&mut bytes).await?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{future::pending, process::Stdio};

    fn shell(script: &str) -> Command {
        let mut command = Command::new("/bin/sh");
        command
            .arg("-c")
            .arg(script)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        command
    }

    #[tokio::test]
    async fn captures_output_and_exit_status_without_waiting_for_the_deadline() {
        let output = capture_command_output(
            shell("printf 'stdout'; printf 'stderr' >&2; exit 7"),
            None,
            64,
            Duration::from_secs(5),
            pending(),
        )
        .await
        .unwrap();
        assert_eq!(output.status.code(), Some(7));
        assert_eq!(output.stdout.unwrap(), b"stdout");
        assert_eq!(output.stderr.unwrap(), b"stderr");
    }

    #[tokio::test]
    async fn bounds_drain_when_a_background_job_keeps_the_pipes_open() {
        let result = timeout(
            Duration::from_secs(3),
            capture_command_output(
                shell("/bin/sleep 4 & exit 0"),
                None,
                64,
                Duration::from_secs(10),
                pending(),
            ),
        )
        .await
        .expect("capture should enforce its shorter post-exit deadline");
        assert!(matches!(result, Err(CaptureError::DrainTimedOut)));
    }

    #[tokio::test]
    async fn cancels_capture_while_a_background_job_holds_the_pipes() {
        let result = capture_command_output(
            shell("/bin/sleep 4 & exit 0"),
            None,
            64,
            Duration::from_secs(10),
            tokio::time::sleep(Duration::from_millis(250)),
        )
        .await;
        assert!(matches!(result, Err(CaptureError::Cancelled)));
    }
}
