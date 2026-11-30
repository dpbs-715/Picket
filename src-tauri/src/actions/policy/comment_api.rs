//! Recognize the REST equivalent of adding one plain comment and bind it to a known remote.

use super::{CommandDecision, classify_platform_cli_command};
use crate::actions::types::{ActionApprovalMode, RemoteRepoIdentity};

pub(crate) fn prepare_platform_cli_command(
    cli: &str,
    args: Vec<String>,
    remotes: &[RemoteRepoIdentity],
    mode: ActionApprovalMode,
    body_text: Option<&str>,
) -> (CommandDecision, Vec<String>) {
    let decision = classify_platform_cli_command(cli, &args, remotes);
    if mode == ActionApprovalMode::Auto
        && body_text.is_none()
        && matches!(decision, CommandDecision::RequireConfirmTier2 { .. })
        && let Some(scoped_args) = scoped_comment_args(cli, &args, remotes)
    {
        return (CommandDecision::AllowTier1, scoped_args);
    }
    (decision, args)
}

fn scoped_comment_args(
    cli: &str,
    args: &[String],
    remotes: &[RemoteRepoIdentity],
) -> Option<Vec<String>> {
    let (command, options) = args.split_first()?;
    if command != "api" {
        return None;
    }
    let mut endpoint = None;
    let mut body = None;
    let mut hostname = None;
    let mut explicit_post = false;
    let mut tokens = options.iter().map(String::as_str);
    while let Some(arg) = tokens.next() {
        match arg {
            "-X" | "--method" if !explicit_post => {
                if tokens.next()? != "POST" {
                    return None;
                }
                explicit_post = true;
            }
            "-f" | "--raw-field" if body.is_none() => {
                body = Some(tokens.next()?.strip_prefix("body=")?);
            }
            "--hostname" if hostname.is_none() => hostname = Some(tokens.next()?),
            path if !path.starts_with('-') && endpoint.is_none() => {
                endpoint = Some(path.strip_prefix('/').unwrap_or(path));
            }
            _ => return None,
        }
    }

    let body = body?;
    // GitLab interprets slash commands on their own line as actions on the issue or MR.
    if body.trim().is_empty()
        || (cli == "glab" && body.lines().any(|l| l.trim_start().starts_with('/')))
    {
        return None;
    }
    let endpoint = endpoint?;
    let segments: Vec<_> = endpoint.split('/').collect();
    let (platform, project, number) = match (cli, segments.as_slice()) {
        ("gh", ["repos", owner, repo, "issues", number, "comments"]) => {
            ("github", format!("{owner}/{repo}"), *number)
        }
        (
            "glab",
            [
                "projects",
                project,
                "issues" | "merge_requests",
                number,
                "notes",
            ],
        ) => (
            "gitlab",
            project.replace("%2F", "/").replace("%2f", "/"),
            *number,
        ),
        _ => return None,
    };
    if number.parse::<u64>().ok()? == 0 || !number.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    if !project.split('/').all(|s| {
        !matches!(s, "" | "." | "..")
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
    }) {
        return None;
    }
    let mut hosts = remotes
        .iter()
        .filter(|r| {
            r.platform == platform
                && r.repo_path.eq_ignore_ascii_case(&project)
                && hostname.is_none_or(|h: &str| r.host.eq_ignore_ascii_case(h))
        })
        .map(|r| r.host.as_str());
    let host = hosts.next()?;
    if hosts.any(|other| !other.eq_ignore_ascii_case(host)) {
        return None;
    }
    Some(vec![
        "api".into(),
        endpoint.into(),
        "--hostname".into(),
        host.into(),
        "-X".into(),
        "POST".into(),
        "-f".into(),
        format!("body={body}"),
    ])
}
