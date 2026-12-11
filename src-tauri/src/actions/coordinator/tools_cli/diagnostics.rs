//! Compact command diagnostics for the timeline, without persisting command output.

use crate::actions::executor::ControlledCliOutput;
use std::time::Instant;

fn cli_failure_category(stderr: &str) -> Option<&'static str> {
    let stderr = stderr.to_ascii_lowercase();
    [
        ("unknown flag", "unsupported_flag"),
        ("authentication failed", "authentication_failed"),
        ("permission denied", "permission_denied"),
        ("could not resolve host", "host_resolution_failed"),
        ("no such host", "host_resolution_failed"),
        ("timed out", "timeout"),
    ]
    .into_iter()
    .find_map(|(message, category)| stderr.contains(message).then_some(category))
}

fn unsupported_cli_flag(stderr: &str) -> Option<&str> {
    stderr.lines().find_map(|line| {
        let line = line.trim();
        let (prefix, rest) = line
            .strip_prefix("Error: ")
            .unwrap_or(line)
            .split_once(':')?;
        if !prefix.eq_ignore_ascii_case("unknown flag") {
            return None;
        }
        let token = rest
            .split_whitespace()
            .next()?
            .trim_matches(['\'', '"', '.']);
        let name = token.split('=').next()?;
        let suffix = name.strip_prefix("--").or_else(|| name.strip_prefix('-'))?;
        (!suffix.is_empty()
            && name.len() <= 64
            && suffix
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-'))
        .then_some(name)
    })
}

pub(super) fn cli_result_label(
    label: &str,
    started: Instant,
    result: &Result<ControlledCliOutput, String>,
) -> String {
    let mut label = format!("{label} · {} ms", started.elapsed().as_millis());
    let (stderr, default_failure) = match result {
        Ok(out) if out.success => return label,
        Ok(out) => {
            if let Some(code) = out.exit_code {
                label.push_str(&format!(" · exit {code}"));
            }
            (out.stderr.as_str(), None)
        }
        Err(err) => (err.as_str(), Some("execution_error")),
    };
    if let Some(reason) = cli_failure_category(stderr).or(default_failure) {
        label.push_str(&format!(" · {reason}"));
        if reason == "unsupported_flag"
            && let Some(flag) = unsupported_cli_flag(stderr)
        {
            label.push_str(": ");
            label.push_str(flag);
        }
    }
    label
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cli_timeline_names_the_unknown_flag_without_saving_its_value_or_stderr() {
        let result = Ok(ControlledCliOutput {
            success: false,
            exit_code: Some(1),
            stdout: String::new(),
            stderr: "    Unknown flag: --description-file=private.md.\nUnrelated output".into(),
            extracted_links: Vec::new(),
        });
        let label = cli_result_label("glab issue note", Instant::now(), &result);
        assert!(label.ends_with("exit 1 · unsupported_flag: --description-file"));
        assert!(!label.contains("private.md"));
        assert!(!label.contains("Unrelated output"));
        assert_eq!(
            unsupported_cli_flag("Error: unknown flag: --description-file."),
            Some("--description-file")
        );
        assert_eq!(
            unsupported_cli_flag("unknown flag: https://example.test/"),
            None
        );
    }
}
