//! Confirmation and current-worktree binding for optional isolated shell pipelines.

mod macos;

use super::context::ActionToolContext;
use crate::{
    actions::{executor::agent_output, types::*},
    i18n::actions as copy,
    pi_runtime::PiToolExecutionResult,
    repository::read_tools::{read_project_text_with_local_keep, validate_safe_repo_path},
};
use serde::Deserialize;
use serde_json::Value;
use std::{collections::HashSet, time::Instant};

const MAX_SCRIPT_BYTES: usize = 8192;
const MAX_INPUT_FILES: usize = 16;
const MAX_INPUT_BYTES: usize = 8 * 1024 * 1024;
const MAX_STDIN_BYTES: usize = 32 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ShellRequest {
    script: String,
    #[serde(default)]
    input_files: Vec<String>,
    stdin_text: Option<String>,
    output: Option<Value>,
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
    _call_id: &str,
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

    let started = Instant::now();
    let out = match macos::execute(&request.script, request.stdin_text.as_deref(), &files)
        .await
        .and_then(|output| agent_output(output, "isolated shell", started.elapsed()))
    {
        Ok(out) => out,
        Err(error) => return PiToolExecutionResult::error(error),
    };
    let result = ctx
        .outputs()
        .preview(&out, request.output.as_ref())
        .shell_json(&out, &local_keep_inputs);
    if out.success {
        PiToolExecutionResult::success(result)
    } else {
        PiToolExecutionResult::error(result)
    }
}
