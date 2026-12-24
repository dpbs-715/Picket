//! Compact command diagnostics for the timeline, without persisting command output.

use crate::{
    actions::executor::ControlledCliOutput,
    i18n::{self, LanguageKind},
};
use std::time::Instant;

// Keep only a well-formed error status, never the URL or server response.
fn http_error_status(stderr: &str) -> Option<u16> {
    stderr
        .split_whitespace()
        .zip(stderr.split_whitespace().skip(1))
        .find_map(|(prefix, value)| {
            if !prefix.trim_start_matches('(').eq_ignore_ascii_case("HTTP") {
                return None;
            }
            let digits = value.trim_end_matches([')', ':', '.', ',']);
            let status = digits.parse::<u16>().ok()?;
            (digits.len() == 3 && (400..600).contains(&status)).then_some(status)
        })
}

fn cli_failure_category(stderr: &str) -> Option<&'static str> {
    let stderr = stderr.to_ascii_lowercase();
    [
        ("unknown flag", "unsupported_flag"),
        ("authentication failed", "authentication_failed"),
        ("permission denied", "permission_denied"),
        ("403 forbidden", "http_forbidden"),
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
    locale: LanguageKind,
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
    let category = cli_failure_category(stderr);
    let status = http_error_status(stderr).or((category == Some("http_forbidden")).then_some(403));
    if let Some(status) = status {
        label.push_str(&format!(" · HTTP {status}"));
        if status == 403 {
            label.push_str(" · ");
            label.push_str(i18n::actions::cli_permission_denied(locale));
        }
    } else if let Some(reason) = category.or(default_failure) {
        if reason == "permission_denied" {
            label.push_str(" · ");
            label.push_str(i18n::actions::cli_permission_denied(locale));
        } else {
            label.push_str(&format!(" · {reason}"));
        }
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
    fn promotion_gitlab_forbidden_is_not_an_authentication_or_merge_failure() {
        for stderr in ["glab: 403 Forbidden (HTTP 403)", "glab: private (HTTP 403)"] {
            let label = cli_result_label(
                LanguageKind::Zh,
                "glab api",
                Instant::now(),
                &Err(stderr.into()),
            );
            assert!(label.contains("HTTP 403"));
            assert!(label.contains(i18n::actions::cli_permission_denied(LanguageKind::Zh)));
            assert!(!label.contains("private"));
        }
        assert_eq!(cli_failure_category("Unrelated issue #403"), None);
    }

    #[test]
    fn http_diagnosis_keeps_only_the_status_not_the_server_message() {
        for (text, expected) in [
            ("glab: private (HTTP 404)", "HTTP 404"),
            ("HTTP 502 Bad Gateway: private", "HTTP 502"),
            ("Issue #404: private", "execution_error"),
            ("HTTP 4030 private", "execution_error"),
        ] {
            let label = cli_result_label(
                LanguageKind::En,
                "glab api",
                Instant::now(),
                &Err(text.into()),
            );
            assert!(label.ends_with(expected), "{label}");
            assert!(!label.contains("private"));
        }
    }

    #[test]
    fn cli_timeline_names_the_unknown_flag_without_saving_its_value_or_stderr() {
        let result = Ok(ControlledCliOutput {
            stats: Default::default(),
            success: false,
            exit_code: Some(1),
            stdout: String::new(),
            stderr: "    Unknown flag: --description-file=private.md.\nUnrelated output".into(),
            extracted_links: Vec::new(),
        });
        let label = cli_result_label(LanguageKind::En, "glab issue note", Instant::now(), &result);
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
