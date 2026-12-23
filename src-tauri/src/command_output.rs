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
    pub stdout_bytes: u64,
    pub stderr_bytes: u64,
}

// Machine consumers use a prefix plus their existing overflow sentinel. Tool
// output keeps both ends if the per-stream history budget is exhausted.
#[derive(Clone, Copy)]
enum Retention {
    Prefix(u64),
    HeadTail(u64),
}

pub(crate) const TOOL_STREAM_BYTES: u64 = 8 * 1024 * 1024;

pub(crate) async fn capture_tool_output(
    command: Command,
    deadline: Duration,
) -> Result<CommandOutput, CaptureError> {
    Box::pin(capture(
        command,
        None,
        Retention::HeadTail(TOOL_STREAM_BYTES),
        deadline,
        std::future::pending(),
        CaptureScope::Child,
        None,
    ))
    .await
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
        Retention::Prefix(output_limit),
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
        Retention::Prefix(stderr_limit),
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
        Retention::HeadTail(output_limit),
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
    retention: Retention,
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
            return read_pipe(stdout, retention).await;
        };
        let mut stdout = stdout.ok_or_else(|| io::Error::other("stdout is unavailable"))?;
        let mut total = 0;
        let mut buffer = vec![0; 64 * 1024];
        loop {
            let count = stdout.read(&mut buffer).await?;
            if count == 0 {
                return Ok((Vec::new(), total));
            }
            total += count as u64;
            sink.send(buffer[..count].to_vec())
                .await
                .map_err(|_| io::Error::other("stdout consumer stopped"))?;
        }
    };
    let io = async { tokio::join!(write, read_stdout, read_pipe(stderr, retention)) };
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
            stdout_bytes: stdout.as_ref().map_or(0, |(_, n)| *n),
            stderr_bytes: stderr.as_ref().map_or(0, |(_, n)| *n),
            stdout: stdout.map(|(bytes, _)| bytes),
            stderr: stderr.map(|(bytes, _)| bytes),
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

/// A storage limit is never a reason to close a running child's pipe. Continue
/// draining to EOF under the enclosing deadline, even when retaining no bytes.
pub(crate) async fn drain_prefix(
    stream: impl AsyncRead + Unpin,
    limit: u64,
) -> io::Result<Vec<u8>> {
    read_pipe(Some(stream), Retention::Prefix(limit))
        .await
        .map(|(bytes, _)| bytes)
}

async fn read_pipe(
    stream: Option<impl AsyncRead + Unpin>,
    retention: Retention,
) -> io::Result<(Vec<u8>, u64)> {
    let mut stream = stream.ok_or_else(|| io::Error::other("output pipe is unavailable"))?;
    let limit = match retention {
        Retention::Prefix(n) | Retention::HeadTail(n) => n,
    };
    let mut bytes = Vec::new();
    (&mut stream).take(limit).read_to_end(&mut bytes).await?;
    let mut total = bytes.len() as u64;
    if total < limit {
        return Ok((bytes, total));
    }
    let mid = bytes.len() / 2;
    let tail = &mut bytes[mid..];
    let mut cursor = 0;
    let mut chunk = vec![0; 32 * 1024];
    loop {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if matches!(retention, Retention::Prefix(_)) || tail.is_empty() {
            continue;
        }
        if n >= tail.len() {
            tail.copy_from_slice(&chunk[n - tail.len()..n]);
            cursor = 0;
        } else {
            let first = n.min(tail.len() - cursor);
            tail[cursor..cursor + first].copy_from_slice(&chunk[..first]);
            tail[..n - first].copy_from_slice(&chunk[first..n]);
            cursor = (cursor + n) % tail.len();
        }
    }
    tail.rotate_left(cursor);
    Ok((bytes, total))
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
    async fn head_tail_retention_counts_every_byte_after_wraparound() {
        for len in [0, 3, 10, 11, 99_999, 300_001] {
            let data: Vec<u8> = (0..len).map(|i| (i % 251) as u8).collect();
            for cap in [0, 1, 10, 11, 82_001] {
                let (kept, bytes) =
                    read_pipe(Some(data.as_slice()), Retention::HeadTail(cap as u64))
                        .await
                        .unwrap();
                assert_eq!(bytes, len as u64);
                let n = len.min(cap);
                assert_eq!(kept, [&data[..n / 2], &data[len - (n - n / 2)..]].concat());
            }
        }
    }

    #[tokio::test]
    async fn full_pipes_do_not_change_the_exit_code_or_stop_side_effects() {
        let output = capture_command_output(
            shell("set -e; head -c 1000000 /dev/zero; head -c 1000000 /dev/zero >&2; exit 17"),
            None,
            32,
            Duration::from_secs(5),
            pending(),
        )
        .await
        .unwrap();
        assert_eq!(output.status.code(), Some(17));
        assert_eq!(output.stdout.unwrap(), vec![0; 32]);
        assert_eq!(output.stderr.unwrap(), vec![0; 32]);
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
