//! Bounded, UTF-8-lossy line reading for managed Run commands and shell environment probes.

use super::types::{MAX_LOG_LINE_BYTES, RunLogStream, strip_ansi_codes};
pub(super) use crate::process_group::{
    ProcessGroupKillGuard, is_process_group_alive, signal_pid_direct, signal_process_group,
    terminate_process_group_hard,
};
#[cfg(unix)]
pub(super) use crate::process_group::{SIGKILL, SIGTERM};
use std::future::Future;
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, BufReader},
    sync::mpsc,
};

const LOG_READER_BUF_CAPACITY: usize = 8 * 1024;
const TRUNCATED_LINE_SUFFIX: &str = " … [truncated]";

/// Trims an incomplete valid multi-byte UTF-8 sequence at the tail of a byte buffer that was
/// cut at a hard byte limit. Truly invalid bytes (e.g. `0xFF`) are preserved so
/// `String::from_utf8_lossy` converts them to `U+FFFD`.
pub(super) fn trim_incomplete_trailing_utf8(bytes: &[u8]) -> &[u8] {
    if bytes.is_empty() {
        return bytes;
    }
    let min_start = bytes.len().saturating_sub(3);
    let mut idx = bytes.len() - 1;
    while idx > min_start && (bytes[idx] & 0b1100_0000) == 0b1000_0000 {
        idx -= 1;
    }
    match std::str::from_utf8(&bytes[idx..]) {
        Err(err) if err.valid_up_to() == 0 && err.error_len().is_none() => &bytes[..idx],
        _ => bytes,
    }
}

fn decode_lossy_line(raw: &[u8], truncated: bool) -> String {
    let slice = if truncated {
        trim_incomplete_trailing_utf8(raw)
    } else {
        raw
    };
    let mut decoded = String::from_utf8_lossy(slice).into_owned();
    if truncated {
        decoded.push_str(TRUNCATED_LINE_SUFFIX);
    }
    decoded
}

/// Defense-in-depth cap ensuring no single stored log line exceeds `max_bytes` of payload text.
pub(super) fn cap_log_text(text: String, max_bytes: usize) -> String {
    if max_bytes == 0 || text.len() <= max_bytes {
        return text;
    }
    if text.ends_with(TRUNCATED_LINE_SUFFIX)
        && text.len() <= max_bytes.saturating_add(TRUNCATED_LINE_SUFFIX.len())
    {
        return text;
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    let mut out = String::with_capacity(end + TRUNCATED_LINE_SUFFIX.len());
    out.push_str(&text[..end]);
    out.push_str(TRUNCATED_LINE_SUFFIX);
    out
}

/// Keep a blank separator after visible output, not a row for every redraw from a
/// terminal progress reporter. Do this before the pipe data reaches the queue.
pub(super) async fn forward_run_output(
    reader: impl AsyncRead + Unpin,
    stream: RunLogStream,
    output: mpsc::Sender<(RunLogStream, String)>,
) {
    let mut previous_blank = true;
    read_bounded_lossy_lines(reader, MAX_LOG_LINE_BYTES, |line| {
        let text = if line.bytes().any(|byte| matches!(byte, 0x1b | b'\r')) {
            strip_ansi_codes(&line)
        } else {
            line
        };
        let blank = text.trim().is_empty();
        let forward = !blank || !previous_blank;
        previous_blank = blank;
        let output = &output;
        async move {
            !forward
                || output
                    .send((stream, if blank { String::new() } else { text }))
                    .await
                    .is_ok()
        }
    })
    .await;
}

/// Reads `\n`-delimited lines from an arbitrary byte stream with strict O(1) memory bounds
/// (`<= max_line_bytes` buffered per line) and lossy UTF-8 decoding.
///
/// - Invalid UTF-8 bytes are replaced with `U+FFFD` (``) instead of terminating the stream.
/// - Lines longer than `max_line_bytes` emit the capped prefix with a truncation marker
///   immediately and discard the remainder up to the next `\n` without allocating.
/// - Trailing `\r` before `\n` is stripped.
pub(super) async fn read_bounded_lossy_lines<R, F, Fut>(
    reader: R,
    max_line_bytes: usize,
    mut on_line: F,
) where
    R: AsyncRead + Unpin,
    F: FnMut(String) -> Fut,
    Fut: Future<Output = bool>,
{
    let cap = max_line_bytes.max(1);
    let mut buf_reader = BufReader::with_capacity(LOG_READER_BUF_CAPACITY, reader);
    let mut line_buf: Vec<u8> = Vec::new();
    let mut discarding_until_newline = false;

    loop {
        let available = match buf_reader.fill_buf().await {
            Ok([]) => break,
            Ok(bytes) => bytes,
            Err(_) => break,
        };

        if discarding_until_newline {
            if let Some(nl_idx) = available.iter().position(|&b| b == b'\n') {
                buf_reader.consume(nl_idx + 1);
                discarding_until_newline = false;
            } else {
                let len = available.len();
                buf_reader.consume(len);
            }
            continue;
        }

        let (slice_end, found_newline) = match available.iter().position(|&b| b == b'\n') {
            Some(idx) => (idx, true),
            None => (available.len(), false),
        };
        let remaining_cap = cap.saturating_sub(line_buf.len());

        if slice_end <= remaining_cap {
            line_buf.extend_from_slice(&available[..slice_end]);
            buf_reader.consume(if found_newline {
                slice_end + 1
            } else {
                slice_end
            });
            if found_newline {
                if line_buf.last() == Some(&b'\r') {
                    line_buf.pop();
                }
                let line = decode_lossy_line(&line_buf, false);
                line_buf.clear();
                if !on_line(line).await {
                    return;
                }
            }
        } else {
            line_buf.extend_from_slice(&available[..remaining_cap]);
            let consume_len = if found_newline {
                slice_end + 1
            } else {
                available.len()
            };
            buf_reader.consume(consume_len);
            discarding_until_newline = !found_newline;

            let line = decode_lossy_line(&line_buf, true);
            line_buf.clear();
            if !on_line(line).await {
                return;
            }
        }
    }

    if !discarding_until_newline && !line_buf.is_empty() {
        if line_buf.last() == Some(&b'\r') {
            line_buf.pop();
        }
        let line = decode_lossy_line(&line_buf, false);
        let _ = on_line(line).await;
    }
}
