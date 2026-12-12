//! Confirmation and current-worktree binding for optional isolated shell pipelines.

mod macos;

use super::context::{ActionToolContext, Tier2RiskLevel, WriteConfirmation};
use crate::{
    actions::{cli_env::redact_sensitive_cli_output, types::*},
    command_output::CommandOutput,
    i18n::actions as copy,
    pi_runtime::PiToolExecutionResult,
    repository::read_tools::{read_project_text_with_local_keep, validate_safe_repo_path},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

const MAX_SCRIPT_BYTES: usize = 8192;
const MAX_INPUT_FILES: usize = 16;
const MAX_INPUT_BYTES: usize = 8 * 1024 * 1024;
const MAX_STDIN_BYTES: usize = 32 * 1024;
const MAX_OUTPUT_CHARS: usize = 16_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ShellRequest {
    script: String,
    #[serde(default)]
    input_files: Vec<String>,
    stdin_text: Option<String>,
}

impl ShellRequest {
    fn validate(&self) -> Result<(), String> {
        if self.script.trim().is_empty()
            || self.script.len() > MAX_SCRIPT_BYTES
            || self
                .script
                .chars()
                .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
        {
            return Err("Supply a non-empty isolated shell script of at most 8 KB, without control characters other than line breaks and tabs.".into());
        }
        if self
            .stdin_text
            .as_ref()
            .is_some_and(|text| text.len() > MAX_STDIN_BYTES || text.contains('\0'))
        {
            return Err("Shell stdin text must be at most 32 KB with no NUL bytes.".into());
        }
        if self.input_files.len() > MAX_INPUT_FILES {
            return Err(format!(
                "Isolated Shell accepts at most {MAX_INPUT_FILES} explicit input files."
            ));
        }
        let mut unique = HashSet::new();
        for path in &self.input_files {
            validate_safe_repo_path(path)?;
            if !unique.insert(path) {
                return Err("List each isolated Shell input file only once.".into());
            }
        }
        Ok(())
    }
}

pub(super) async fn handle_run_project_shell(
    ctx: &ActionToolContext,
    call_id: &str,
    args: Value,
) -> PiToolExecutionResult {
    if !macos::available() {
        return PiToolExecutionResult::error(copy::action_shell_unavailable(ctx.locale));
    }
    let request = match serde_json::from_value::<ShellRequest>(args) {
        Ok(request) => request,
        Err(err) => {
            return PiToolExecutionResult::error(format!("Invalid isolated shell request: {err}"));
        }
    };
    if let Err(reason) = request.validate() {
        return PiToolExecutionResult::error(reason);
    }
    let root = match ctx
        .store
        .worktree_root_for_target(&ctx.target, ctx.locale)
        .await
    {
        Ok(root) if root == ctx.root => root,
        _ => return PiToolExecutionResult::error(copy::action_shell_unavailable(ctx.locale)),
    };
    // Capture only the explicitly named text files. Nothing in the actual project,
    // including other drafts or newly modified inputs, is mounted into the command.
    let mut files = Vec::with_capacity(request.input_files.len());
    let mut local_keep_inputs = Vec::new();
    let mut total_bytes = 0;
    for path in &request.input_files {
        let file = match read_project_text_with_local_keep(&root, path, Some(&ctx.local_keep_paths))
        {
            Ok(file) => file,
            Err(err) => return PiToolExecutionResult::error(err),
        };
        if file.local_keep {
            local_keep_inputs.push(path.as_str());
        }
        total_bytes += file.text.len();
        if total_bytes > MAX_INPUT_BYTES {
            return PiToolExecutionResult::error(
                "Isolated Shell input exceeds 8 MB total. Choose fewer files.",
            );
        }
        files.push((path.clone(), file.text));
    }
    // The approval mode changes only whether to ask. Execution is always offline,
    // on read-only copies with scratch-only writes; there is no unrestricted retry.
    if let Err(declined) = ctx
        .confirm_write(
            call_id,
            Tier2RiskLevel::RoutineWrite,
            WriteConfirmation::IsolatedShell {
                script: &request.script,
                input_files: &request.input_files,
                local_keep_inputs: &local_keep_inputs,
            },
            copy::action_shell_declined(ctx.locale),
        )
        .await
    {
        return declined;
    }
    let label = copy::action_tool_status_label(ctx.locale, "run_project_shell", "");
    (ctx.emit)(
        ActionSessionStatus::Running,
        None,
        Some(WorkflowUiMessage {
            id: format!("progress-{}", ctx.run_id),
            kind: "progress".into(),
            title: ctx.action_label.clone(),
            description: label.clone(),
            progress: Some(WorkflowMessageProgress::stage(label)),
            card: ctx
                .run_state
                .lock()
                .ok()
                .and_then(|state| state.published_card.clone()),
            scope: None,
            files: None,
            commits: None,
            options: None,
            links: None,
            questionnaire: None,
        }),
        None,
    );

    match macos::execute(&request.script, request.stdin_text.as_deref(), &files).await {
        Ok(output) => shell_result(output, &local_keep_inputs),
        Err(error) => PiToolExecutionResult::error(error),
    }
}

fn format_stream(stream: std::io::Result<Vec<u8>>) -> Result<(String, bool), String> {
    let mut bytes = stream.map_err(|err| format!("Cannot read isolated shell output: {err}"))?;
    let capture_limit = macos::SHELL_OUTPUT_LIMIT as usize;
    let capture_truncated = bytes.len() > capture_limit;
    bytes.truncate(capture_limit);
    let redacted = redact_sensitive_cli_output(&String::from_utf8_lossy(&bytes));
    let mut chars = redacted.chars();
    let text = chars.by_ref().take(MAX_OUTPUT_CHARS).collect::<String>();
    Ok((text, capture_truncated || chars.next().is_some()))
}

fn shell_result(output: CommandOutput, local_keep_inputs: &[&str]) -> PiToolExecutionResult {
    let (stdout, stdout_truncated) = match format_stream(output.stdout) {
        Ok(stream) => stream,
        Err(err) => return PiToolExecutionResult::error(err),
    };
    let (stderr, stderr_truncated) = match format_stream(output.stderr) {
        Ok(stream) => stream,
        Err(err) => return PiToolExecutionResult::error(err),
    };
    let result = json!({
        "exitCode": output.status.code(),
        "stdout": stdout,
        "stderr": stderr,
        "stdoutTruncated": stdout_truncated,
        "stderrTruncated": stderr_truncated,
        "localKeepInputs": local_keep_inputs,
        "projectModified": false,
    })
    .to_string();
    if output.status.success() {
        PiToolExecutionResult::success(result)
    } else {
        PiToolExecutionResult::error(result)
    }
}
