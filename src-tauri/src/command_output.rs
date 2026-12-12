//! Bounded capture for short-lived commands with piped output (not managed Run services).

#[cfg(target_os = "macos")]
mod process_session;

use std::{io, process::ExitStatus, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::mpsc,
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
        None,
    ))
}

/// Feed stdout to a bounded consumer without retaining a second copy. Stderr,
/// cancellation, deadlines and child cleanup use the normal capture path.
pub(crate) fn stream_command_stdout<'a>(
    command: Command,
    stdout: mpsc::Sender<Vec<u8>>,
    stderr_limit: u64,
    deadline: Duration,
    cancel: impl Future<Output = ()> + Send + 'a,
) -> impl Future<Output = Result<CommandOutput, CaptureError>> + Send + 'a {
    Box::pin(capture(
        command,
        None,
        stderr_limit,
        deadline,
        cancel,
        CaptureScope::Child,
        Some(stdout),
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
        None,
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
    stdout_sink: Option<mpsc::Sender<Vec<u8>>>,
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
    let read_stdout = async move {
        let Some(sink) = stdout_sink else {
            return read_capped(stdout, output_limit).await;
        };
        let mut stdout = stdout.ok_or_else(|| io::Error::other("stdout is unavailable"))?;
        let mut buffer = vec![0; 64 * 1024];
        loop {
            let count = stdout.read(&mut buffer).await?;
            if count == 0 {
                return Ok(Vec::new());
            }
            sink.send(buffer[..count].to_vec())
                .await
                .map_err(|_| io::Error::other("stdout consumer stopped"))?;
        }
    };
    let io = async { tokio::join!(write, read_stdout, read_capped(stderr, output_limit)) };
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
    async fn streaming_only_replaces_stdout_capture_and_keeps_stderr_capped() {
        let (sender, mut chunks) = mpsc::channel::<Vec<u8>>(1);
        let read = async move {
            let mut bytes = Vec::new();
            while let Some(chunk) = chunks.recv().await {
                bytes.extend(chunk);
            }
            bytes
        };
        let (result, stdout) = tokio::join!(
            stream_command_stdout(
                shell("printf 'streamed'; printf 'diagnostic' >&2"),
                sender,
                4,
                Duration::from_secs(5),
                pending(),
            ),
            read,
        );
        let output = result.unwrap();
        assert!(output.status.success());
        assert!(output.stdout.unwrap().is_empty());
        assert_eq!(stdout, b"streamed");
        assert_eq!(output.stderr.unwrap(), b"diag");
    }

    #[tokio::test]
    async fn streaming_honors_cancellation_while_the_consumer_is_backpressured() {
        let (sender, _chunks) = mpsc::channel(1);
        sender.try_send(Vec::new()).unwrap();
        let result = stream_command_stdout(
            shell("printf 'blocked'"),
            sender,
            64,
            Duration::from_secs(5),
            tokio::time::sleep(Duration::from_millis(50)),
        )
        .await;
        assert!(matches!(result, Err(CaptureError::Cancelled)));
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
