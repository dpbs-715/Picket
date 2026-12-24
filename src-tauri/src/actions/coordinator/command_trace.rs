//! Project command summaries are persisted. Never copy snippets, model prose or output
//! into the trace; the approval dialog still uses the actual command preview.
use crate::{
    actions::{executor::ControlledCliOutput, policy::validate_repo_command_target},
    i18n::{LanguageKind, actions::action_tool_status_label, actions::command as copy},
    pi_runtime::RepoCommandPurpose,
};
use serde_json::Value;

fn node_inline_flag(args: &Value) -> Option<&'static str> {
    for arg in args.as_array()? {
        let arg = arg.as_str()?;
        match arg.split('=').next()? {
            "--eval" => return Some("--eval"),
            "--print" => return Some("--print"),
            short if short.starts_with("-e") => return Some("-e"),
            short if short.starts_with("-p") => return Some("-p"),
            "--" => break,
            option if option.starts_with('-') => continue,
            _ => break,
        }
    }
    None
}

fn command_hint(first: &str) -> &str {
    match first {
        "test" | "run" | "check" | "lint" | "typecheck" | "build" | "fmt" | "clippy"
        | "--check" | "--test" | "--max-warnings" | "--noEmit" | "--version" | "--help" | "-c" => {
            first
        }
        // Keep ordinary script names useful without treating argument text as a safe preview.
        path if !path.starts_with('-')
            && path
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-._/".contains(&b))
            && matches!(
                path.rsplit_once('.'),
                Some((_, "js" | "mjs" | "cjs" | "ts" | "py"))
            ) =>
        {
            path.rsplit('/').next().unwrap_or_default()
        }
        _ => "",
    }
}

pub(super) fn label(locale: LanguageKind, args: &Value) -> String {
    let command = args["command"]
        .as_str()
        .and_then(|name| validate_repo_command_target(name).ok())
        .unwrap_or_else(|| "command".into());
    let first = args["args"].get(0).and_then(Value::as_str).unwrap_or("");
    let inline = if command == "node" {
        node_inline_flag(&args["args"])
    } else {
        None
    };
    let hint = inline.unwrap_or_else(|| command_hint(first));
    let detail = format!("{command} {hint}");
    let mut label = action_tool_status_label(locale, "run_repo_command", detail.trim());
    let purpose = RepoCommandPurpose::from_args(args)
        .map(|purpose| copy::purpose(locale, purpose))
        .or_else(|| inline.map(|_| copy::inline_script(locale)));
    if let Some(purpose) = purpose {
        label.push_str(" · ");
        label.push_str(purpose);
    }
    label
}

/// Only the fixed code reaches the timeline. Coordinates refer to the retained,
/// redacted stream, so the Agent can inspect a diagnostic outside its preview.
pub(super) struct Diagnostic {
    pub code: &'static str,
    pub stream: &'static str,
    pub line: usize,
}

pub(super) fn diagnose(out: &ControlledCliOutput) -> Option<Diagnostic> {
    for (stream, text) in [("stderr", &out.stderr), ("stdout", &out.stdout)] {
        for (index, line) in text.lines().enumerate() {
            let line = line.trim();
            // Node's TAP reporter prefixes child-process diagnostics with '# '.
            let line = line.strip_prefix("# ").unwrap_or(line).trim_start();
            if let Some(code) = line_failure(out, line) {
                return Some(Diagnostic {
                    code,
                    stream,
                    line: index + 1,
                });
            }
        }
    }
    None
}

fn line_failure(out: &ControlledCliOutput, line: &str) -> Option<&'static str> {
    if out.exit_code == Some(127)
        && (line.ends_with(": node: not found")
            || line.ends_with(": node: No such file or directory"))
    {
        return Some("nodeNotFound");
    }
    if line.contains("ESLint found too many warnings") {
        let skipped = "File ignored because no matching configuration was supplied";
        return Some(
            if out.stderr.contains(skipped) || out.stdout.contains(skipped) {
                "eslintUnmatchedConfig"
            } else {
                "eslintWarningLimit"
            },
        );
    }
    if line.starts_with("Error [ERR_MODULE_NOT_FOUND]: Cannot find ") {
        return Some("importNotFound");
    }
    if let Some(target) = line.strip_prefix("Error: Cannot find module '")
        && target.starts_with(['.', '/'])
    {
        return Some("localModuleNotFound");
    }
    if line.starts_with("Error: Cannot find module ")
        || line.starts_with("Error [ERR_MODULE_NOT_FOUND]:")
        || line.starts_with("code: 'MODULE_NOT_FOUND'")
    {
        return Some("moduleNotFound");
    }
    if line.starts_with("error: 'Unexpected dependency:")
        || line.starts_with("AssertionError [ERR_ASSERTION]: Unexpected dependency:")
    {
        return Some("unexpectedDependency");
    }
    if line.contains("Unknown rule ") && (line.contains('✖') || line.starts_with("Unknown rule "))
    {
        return Some("unknownLintRule");
    }
    if line.starts_with("[warn] Code style issues found") && line.contains("Prettier") {
        return Some("prettierMismatch");
    }
    match line.split_once(':')? {
        ("SyntaxError", _) => Some("syntaxError"),
        ("ReferenceError", _) => Some("referenceError"),
        ("TypeError", _) => Some("typeError"),
        ("AssertionError" | "AssertionError [ERR_ASSERTION]", _) | ("code", " 'ERR_ASSERTION'") => {
            Some("assertionError")
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn inline_labels_never_display_eval_payloads_or_unrecognized_purposes() {
        for (args, option) in [
            (json!(["-e", "private"]), "-e"),
            (json!(["--input-type=module", "--eval=private"]), "--eval"),
            (json!(["-pprivate.js"]), "-p"),
        ] {
            let command = json!({"command":"node", "args":args, "purpose":"private\ntext"});
            assert_eq!(
                label(LanguageKind::En, &command),
                format!("Running node {option} · Inline script")
            );
        }
        assert_eq!(
            label(
                LanguageKind::En,
                &json!({"command":"node", "args":["scripts/test.mjs", "-e"]})
            ),
            "Running node test.mjs"
        );
        assert_eq!(
            label(
                LanguageKind::En,
                &json!({"command":"pnpm", "args":["test"]})
            ),
            "Running pnpm test"
        );
    }

    #[test]
    fn recognized_failures_use_fixed_messages_and_unknown_output_stays_private() {
        let failure_code = |out: &ControlledCliOutput| diagnose(out).map(|d| d.code);
        let mut out = ControlledCliOutput {
            stats: Default::default(),
            success: false,
            exit_code: Some(1),
            stdout: "0:0 warning File ignored because no matching configuration was supplied"
                .into(),
            stderr: "ESLint found too many warnings (maximum: 0).".into(),
            extracted_links: vec![],
        };
        let code = failure_code(&out).unwrap();
        assert!(copy::failure(LanguageKind::En, code).contains("no matching configuration"));
        assert!(copy::failure(LanguageKind::Zh, code).contains("没有匹配配置"));
        out.stdout.clear();
        assert_eq!(failure_code(&out), Some("eslintWarningLimit"));
        for (line, code) in [
            ("Error [ERR_MODULE_NOT_FOUND]: private", "moduleNotFound"),
            ("[eval]:1\nprivate\nSyntaxError: private", "syntaxError"),
            ("ReferenceError: private", "referenceError"),
            ("TypeError: private", "typeError"),
            ("AssertionError [ERR_ASSERTION]: private", "assertionError"),
        ] {
            out.stderr = line.into();
            assert_eq!(failure_code(&out), Some(code));
            assert!(!copy::failure(LanguageKind::En, code).contains("private"));
        }
        out.stderr = "uncategorized failure: private".into();
        assert_eq!(failure_code(&out), None);
        for (line, expected) in [
            (
                "# Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'private'",
                "ERR_MODULE_NOT_FOUND",
            ),
            ("Error: Cannot find module './private'", "local module"),
            ("  code: 'ERR_ASSERTION'", "AssertionError"),
            ("  error: 'Unexpected dependency: private'", "dependency"),
            ("  9:2  ✖  Unknown rule private.  private", "rule"),
            (
                "[warn] Code style issues found in the above file. Run Prettier to fix.",
                "Prettier",
            ),
        ] {
            out.stdout = line.into();
            let code = failure_code(&out).expect(line);
            let message = copy::failure(LanguageKind::En, code);
            assert!(
                message.contains(expected) && !message.contains("private"),
                "{message}"
            );
            assert_ne!(
                copy::failure(LanguageKind::Zh, code),
                copy::failure(LanguageKind::Zh, "unknown")
            );
        }
    }
}
