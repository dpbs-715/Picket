//! Transient, redacted output owned by one tool loop. No arguments, file paths,
//! output IDs or archived text are serialized into the session checkpoint.
#[cfg(test)]
mod tests;
mod view;

use super::{command_trace::Diagnostic, context::ActionToolContext};
use crate::{actions::executor::ControlledCliOutput, pi_runtime::PiToolExecutionResult};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    fs::File,
    io::{self, Write},
    os::unix::fs::FileExt,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};
use view::{Query, View};

const HISTORY_BYTES: usize = 64 * 1024 * 1024;
const MAX_ENTRIES: usize = 128;
const INLINE_BYTES: usize = 64 * 1024;
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Default)]
pub(super) struct OutputHistory(Arc<Mutex<History>>);

#[derive(Default)]
struct History {
    entries: VecDeque<Arc<Entry>>,
    closed: bool,
}

struct Entry {
    id: String,
    stdout_len: usize,
    size: usize,
    data: Data,
    exit_code: Option<i32>,
    stats: crate::actions::executor::OutputStats,
}

enum Data {
    Inline(String, String),
    // Anonymous private files are reclaimed even on crash; never accept a path from Pi.
    Spilled(File),
}

impl Entry {
    fn load(&self, stderr: bool) -> io::Result<String> {
        let file = match &self.data {
            Data::Inline(out, err) => return Ok(if stderr { err } else { out }.clone()),
            Data::Spilled(file) => file,
        };
        let (start, len) = if stderr {
            (self.stdout_len, self.size - self.stdout_len)
        } else {
            (0, self.stdout_len)
        };
        let mut bytes = vec![0; len];
        file.read_exact_at(&mut bytes, start as u64)?;
        String::from_utf8(bytes).map_err(io::Error::other)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadRequest {
    output_id: String,
    #[serde(flatten)]
    query: Query,
}

impl OutputHistory {
    pub(super) fn close(&self) {
        if let Ok(mut history) = self.0.lock() {
            history.closed = true;
            history.entries.clear();
        }
    }

    fn save(&self, out: &ControlledCliOutput) -> Option<String> {
        let size = out.stdout.len() + out.stderr.len();
        if size == 0 || size > HISTORY_BYTES {
            return None;
        }
        let data = if size <= INLINE_BYTES {
            Data::Inline(out.stdout.clone(), out.stderr.clone())
        } else {
            let mut file = tempfile::tempfile().ok()?;
            file.write_all(out.stdout.as_bytes()).ok()?;
            file.write_all(out.stderr.as_bytes()).ok()?;
            Data::Spilled(file)
        };
        let id = format!("cmd-{}", NEXT_ID.fetch_add(1, Ordering::Relaxed));
        let mut history = self.0.lock().ok()?;
        if history.closed {
            return None;
        }
        let entries = &mut history.entries;
        let mut used: usize = entries.iter().map(|e| e.size).sum();
        while entries.len() >= MAX_ENTRIES || used + size > HISTORY_BYTES {
            used -= entries.pop_front()?.size;
        }
        entries.push_back(Arc::new(Entry {
            id: id.clone(),
            size,
            stdout_len: out.stdout.len(),
            data,
            exit_code: out.exit_code,
            stats: out.stats.clone(),
        }));
        Some(id)
    }

    pub(super) fn read(&self, args: Value) -> PiToolExecutionResult {
        let Ok(request) = serde_json::from_value::<ReadRequest>(args) else {
            return PiToolExecutionResult::error(
                "Expected outputId and valid output selection fields.",
            );
        };
        let entry = self.0.lock().ok().and_then(|history| {
            history
                .entries
                .iter()
                .find(|e| e.id == request.output_id)
                .cloned()
        });
        let Some(entry) = entry else {
            return PiToolExecutionResult::error(
                "Unknown or expired outputId for this run. No command was executed.",
            );
        };
        let mut result = json!({"outputId":entry.id,"exitCode":entry.exit_code,"durationMs":entry.stats.duration_ms});
        for (index, key) in ["stdout", "stderr"].into_iter().enumerate() {
            if !request.query.includes(key) {
                continue;
            }
            let Ok(text) = entry.load(index == 1) else {
                return PiToolExecutionResult::error(
                    "Cannot read saved output. No command was executed.",
                );
            };
            let view = request.query.select(&text, false);
            let (bytes, incomplete) = if index == 0 {
                (entry.stats.stdout_bytes, entry.stats.stdout_incomplete)
            } else {
                (entry.stats.stderr_bytes, entry.stats.stderr_incomplete)
            };
            result[key] = json!({"text":view.text, "lines":view.lines, "bytes":bytes, "truncated":view.truncated,
                "historyIncomplete":incomplete});
        }
        PiToolExecutionResult::success(result.to_string())
    }

    pub(super) fn preview(&self, out: &ControlledCliOutput, selection: Option<&Value>) -> Preview {
        let query = selection
            .and_then(|s| serde_json::from_value::<Query>(s.clone()).ok())
            .unwrap_or_default();
        let id = self.save(out);
        let render = |key, text: &str| {
            if query.includes(key) {
                query.select(text, true)
            } else {
                View::omitted(text)
            }
        };
        Preview {
            id,
            stdout: render("stdout", &out.stdout),
            stderr: render("stderr", &out.stderr),
        }
    }

    pub(super) fn cli_result(
        &self,
        out: &ControlledCliOutput,
        args: &Value,
    ) -> PiToolExecutionResult {
        let body = self.preview(out, args.get("output")).cli_text(out, None);
        if out.success {
            PiToolExecutionResult::success(body)
        } else {
            PiToolExecutionResult::error(body)
        }
    }
}

impl ActionToolContext {
    pub(super) fn outputs(&self) -> OutputHistory {
        self.run_state
            .lock()
            .map(|state| state.outputs.clone())
            .unwrap_or_default()
    }
}

pub(super) struct Preview {
    id: Option<String>,
    stdout: View,
    stderr: View,
}

impl Preview {
    fn failure_lookup(&self, diagnostic: Option<&Diagnostic>) -> Option<Value> {
        let id = self.id.as_ref()?;
        let stream = match (self.stdout.truncated, self.stderr.truncated) {
            (false, false) => return None,
            (true, false) => "stdout",
            (false, true) => "stderr",
            (true, true) => "both",
        };
        if let Some(d) = diagnostic {
            if stream != "both" && stream != d.stream {
                return None;
            }
            const DIAGNOSTIC_LINES: usize = 8;
            return Some(
                json!({"outputId":id, "stream":d.stream, "offset":d.line, "limit":DIAGNOSTIC_LINES}),
            );
        }
        Some(json!({"outputId":id, "stream":stream}))
    }

    pub(super) fn cli_text(
        &self,
        out: &ControlledCliOutput,
        diagnostic: Option<&Diagnostic>,
    ) -> String {
        let stats = &out.stats;
        let incomplete = stats.stdout_incomplete || stats.stderr_incomplete;
        let truncated = self.stdout.truncated || self.stderr.truncated || incomplete;
        let history = if let Some(id) = &self.id {
            format!(" · outputId: {id}")
        } else if truncated {
            " · history unavailable".into()
        } else {
            String::new()
        };
        let partial = if incomplete {
            " · historyIncomplete: true"
        } else {
            ""
        };
        let mut hints = String::new();
        if !out.success {
            if let Some(d) = diagnostic {
                hints.push_str(&format!(
                    "\ndiagnostic: {} ({} line {})",
                    d.code, d.stream, d.line
                ));
            }
            if let Some(query) = self.failure_lookup(diagnostic) {
                hints.push_str(&format!("\nread_command_output: {query}"));
            }
        }
        format!(
            "exitCode: {} · {} ms{history} · truncated: {truncated}{partial}{hints}\nstdoutBytes: {} · stderrBytes: {}\nstdout:\n{}\nstderr:\n{}",
            out.exit_code
                .map_or_else(|| "unavailable".into(), |code| code.to_string()),
            stats.duration_ms,
            stats.stdout_bytes,
            stats.stderr_bytes,
            self.stdout.text,
            self.stderr.text
        )
    }

    #[cfg(target_os = "macos")]
    pub(super) fn shell_json(
        self,
        out: &ControlledCliOutput,
        local_keep_inputs: &[&str],
    ) -> String {
        let stats = &out.stats;
        json!({
            "exitCode":out.exit_code, "outputId":self.id, "durationMs":stats.duration_ms,
            "stdout":self.stdout.text, "stderr":self.stderr.text,
            "stdoutBytes":stats.stdout_bytes, "stderrBytes":stats.stderr_bytes,
            "stdoutTruncated":self.stdout.truncated || stats.stdout_incomplete,
            "stderrTruncated":self.stderr.truncated || stats.stderr_incomplete,
            "historyIncomplete":stats.stdout_incomplete || stats.stderr_incomplete,
            "localKeepInputs":local_keep_inputs, "projectModified":false,
        })
        .to_string()
    }
}
