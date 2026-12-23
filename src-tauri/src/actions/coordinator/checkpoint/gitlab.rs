//! Read-only verification of known GitLab MRs before resuming a saved submission.

use super::super::links::gitlab_remote_destination;
use crate::actions::{
    executor::exec_controlled_platform_cli,
    policy::{CommandDecision, classify_platform_cli_command},
    session_store::SubmitSessionLedger,
    types::RemoteRepoIdentity,
};
use serde::Deserialize;
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::Url;
use tokio::time::{Instant, timeout_at};

const RESUME_CHECK_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, PartialEq, Eq)]
pub(super) enum UnverifiedGitLabMr {
    Project(Option<u64>),
    Lookup(u64),
    Changed(u64),
    AutoMergePending(u64),
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum MergeRequestState {
    #[serde(alias = "open")]
    Opened,
    Closed,
    Merged,
}

impl MergeRequestState {
    fn as_checkpoint_value(self) -> &'static str {
        match self {
            Self::Opened => "open",
            Self::Closed => "closed",
            Self::Merged => "merged",
        }
    }
}

#[derive(Deserialize)]
struct LiveMergeRequest {
    iid: u64,
    state: MergeRequestState,
    source_branch: String,
    target_branch: String,
    sha: Option<String>,
    #[serde(default)]
    merge_when_pipeline_succeeds: bool,
}

struct RecordedMergeRequest<'a> {
    number: Option<&'a str>,
    url: Option<&'a str>,
    remote: Option<&'a str>,
    source_branch: Option<&'a str>,
    target_branch: Option<&'a str>,
    submitted_head: Option<&'a str>,
}

fn parse_iid(raw: &str) -> Option<u64> {
    let raw = raw.trim();
    let raw = raw.strip_prefix('!').unwrap_or(raw);
    if !raw.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    raw.parse().ok().filter(|&iid| iid > 0)
}

fn project_from_mr_url(raw: &str) -> Option<(Url, u64)> {
    let mut url = Url::parse(raw).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || raw.contains('\\')
        || raw.chars().any(|ch| ch.is_whitespace() || ch.is_control())
    {
        return None;
    }
    let (project, number) = url
        .path()
        .trim_end_matches('/')
        .rsplit_once("/-/merge_requests/")?;
    let (project, iid) = (project.to_owned(), parse_iid(number)?);
    url.set_path(&project);
    url.set_query(None);
    url.set_fragment(None);
    Some((url, iid))
}

fn unique_gitlab_project(remotes: &[RemoteRepoIdentity], name: Option<&str>) -> Option<Url> {
    let mut projects = remotes.iter().filter_map(|remote| {
        if remote.platform != "gitlab" || name.is_some_and(|name| remote.remote != name) {
            return None;
        }
        let mut url = Url::parse(&remote.url).ok()?;
        let project_path = format!("/{}", remote.repo_path);
        url.set_path(&project_path);
        matches!(url.scheme(), "http" | "https").then_some(url)
    });
    let project = projects.next()?;
    projects.all(|other| other == project).then_some(project)
}

fn scoped_view_args(
    project: &Url,
    iid: u64,
    remotes: &[RemoteRepoIdentity],
) -> Option<Vec<String>> {
    let args = vec![
        "mr".into(),
        "view".into(),
        iid.to_string(),
        "--repo".into(),
        project.to_string(),
        "--output".into(),
        "json".into(),
    ];
    remotes
        .iter()
        .filter(|remote| remote.platform != "github")
        .any(|remote| {
            classify_platform_cli_command("glab", &args, std::slice::from_ref(remote))
                == CommandDecision::ReadOnly
        })
        .then_some(args)
}

impl RecordedMergeRequest<'_> {
    fn scoped_lookup(
        &self,
        remotes: &[RemoteRepoIdentity],
    ) -> Result<Option<(u64, Vec<String>)>, UnverifiedGitLabMr> {
        let iid = self.number.and_then(parse_iid);
        if let Some(url) = self.url.filter(|url| !url.is_empty()) {
            // Do not treat GitHub PR links or unrelated URLs as GitLab MR identities.
            if !url.contains("/-/merge_requests/") {
                return Ok(None);
            }
            let (project, url_iid) =
                project_from_mr_url(url).ok_or(UnverifiedGitLabMr::Project(iid))?;
            if self.number.is_some() && iid != Some(url_iid) {
                return Err(UnverifiedGitLabMr::Project(iid));
            }
            let args = scoped_view_args(&project, url_iid, remotes).or_else(|| {
                // Self-managed GitLab can publish a short internal hostname. Only
                // reuse the alias when a single origin serves the same project.
                if !project.domain().is_some_and(|host| !host.contains('.')) {
                    return None;
                }
                let destination = gitlab_remote_destination(&project, project.path(), remotes)?;
                scoped_view_args(&destination, url_iid, remotes)
            });
            return args
                .map(|args| Some((url_iid, args)))
                .ok_or(UnverifiedGitLabMr::Project(Some(url_iid)));
        }
        let Some(iid) = iid else { return Ok(None) };
        if !remotes.iter().any(|remote| remote.platform == "gitlab") {
            return Ok(None);
        }
        let args = unique_gitlab_project(remotes, self.remote)
            .and_then(|project| scoped_view_args(&project, iid, remotes))
            .ok_or(UnverifiedGitLabMr::Project(Some(iid)))?;
        Ok(Some((iid, args)))
    }

    async fn read_live_state(
        &self,
        root: &Path,
        remotes: &[RemoteRepoIdentity],
        cli_dirs: Option<&[PathBuf]>,
        deadline: Instant,
    ) -> Result<Option<MergeRequestState>, UnverifiedGitLabMr> {
        let Some((iid, args)) = self.scoped_lookup(remotes)? else {
            return Ok(None);
        };
        let output = timeout_at(
            deadline,
            exec_controlled_platform_cli("glab", root, &args, None, None, cli_dirs),
        )
        .await
        .ok()
        .and_then(Result::ok)
        .filter(|out| out.success && !out.stats.stdout_incomplete)
        .ok_or(UnverifiedGitLabMr::Lookup(iid))?;
        let live: LiveMergeRequest =
            serde_json::from_str(&output.stdout).map_err(|_| UnverifiedGitLabMr::Lookup(iid))?;
        if live.iid != iid
            || self
                .source_branch
                .is_some_and(|branch| live.source_branch != branch)
            || self
                .target_branch
                .is_some_and(|branch| live.target_branch != branch)
            || self.submitted_head.is_some_and(|sha| {
                !live
                    .sha
                    .as_deref()
                    .is_some_and(|head| head.eq_ignore_ascii_case(sha))
            })
        {
            return Err(UnverifiedGitLabMr::Changed(iid));
        }
        if live.state == MergeRequestState::Opened && live.merge_when_pipeline_succeeds {
            return Err(UnverifiedGitLabMr::AutoMergePending(iid));
        }
        Ok(Some(live.state))
    }
}

pub(super) async fn refresh_recorded_mrs(
    ledger: &mut SubmitSessionLedger,
    root: &Path,
    remotes: &[RemoteRepoIdentity],
    cli_dirs: Option<&[PathBuf]>,
) -> Result<usize, UnverifiedGitLabMr> {
    let deadline = Instant::now() + RESUME_CHECK_TIMEOUT;
    let mut checked = 0;
    for group in &mut ledger.groups {
        let mr = RecordedMergeRequest {
            number: group.pr_number.as_deref(),
            url: group.pr_url.as_deref(),
            remote: group.remote.as_deref(),
            source_branch: group.branch.as_deref(),
            target_branch: ledger.first_target.as_deref(),
            submitted_head: group.verified_head_sha.as_deref(),
        };
        if let Some(state) = mr
            .read_live_state(root, remotes, cli_dirs, deadline)
            .await?
        {
            group.pr_state = Some(state.as_checkpoint_value().into());
            checked += 1;
        }
    }
    if let Some(promotion) = &mut ledger.promotion {
        let mr = RecordedMergeRequest {
            number: promotion.pr_number.as_deref(),
            url: promotion.pr_url.as_deref(),
            remote: None,
            source_branch: Some(&promotion.source_branch),
            target_branch: Some(&promotion.target_branch),
            submitted_head: promotion.verified_head_sha.as_deref(),
        };
        if let Some(state) = mr
            .read_live_state(root, remotes, cli_dirs, deadline)
            .await?
        {
            promotion.pr_state = Some(state.as_checkpoint_value().into());
            checked += 1;
        }
    }
    Ok(checked)
}

#[cfg(test)]
mod tests;
