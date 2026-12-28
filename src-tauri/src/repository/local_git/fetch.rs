use super::{LocalGitOutcome, Operation, REF_HOOKS};
use crate::{
    i18n::repository::local_git::{Text, message},
    repository::{Result, parse, remote::tracking_destination},
};

pub(super) enum Scope<'a> {
    Remote,
    BranchList,
    Branch(&'a str),
    Activation(&'a str),
}

impl Operation<'_> {
    pub(super) async fn fetch_upstream(&self, expected: &str) -> Result<LocalGitOutcome> {
        let spec = self
            .store
            .branch_upstream_spec(&self.root, &self.before.branch)
            .await?
            .filter(|spec| {
                spec.display == expected && spec.tracking_ref == format!("refs/remotes/{expected}")
            })
            .ok_or_else(|| message(self.locale(), Text::FetchScope))?;
        self.fetch_remote(&spec.remote, Scope::Activation(&spec.remote_branch))
            .await
    }

    pub(super) async fn fetch_remote(
        &self,
        remote: &str,
        scope: Scope<'_>,
    ) -> Result<LocalGitOutcome> {
        let locale = self.locale();
        let unavailable = || message(locale, Text::FetchRemoteUnavailable);
        let unsafe_scope = || message(locale, Text::FetchScope);
        let failed = || message(locale, Text::FetchFailed);
        if remote.is_empty()
            || remote.starts_with('-')
            || remote
                .chars()
                .any(|ch| ch.is_whitespace() || ch.is_control())
        {
            return Err(unavailable().into());
        }
        let remotes = self.store.list_remotes_unlocked(&self.root).await?;
        if !remotes.iter().any(|name| name == remote) {
            return Err(unavailable().into());
        }
        // A menu opening is not a user choice of remote. Recheck the automatic
        // destination under the write lock, even if the UI had only one remote.
        if matches!(scope, Scope::BranchList)
            && remotes.len() > 1
            && self
                .store
                .branch_upstream_spec(&self.root, &self.before.branch)
                .await?
                .is_none_or(|spec| spec.remote != remote)
        {
            return Err(unsafe_scope().into());
        }
        // A wildcard for one configured remote must not write a nested remote's namespace.
        if remotes.iter().any(|name| {
            name != remote
                && (name
                    .strip_prefix(remote)
                    .is_some_and(|rest| rest.starts_with('/'))
                    || remote
                        .strip_prefix(name)
                        .is_some_and(|rest| rest.starts_with('/')))
        }) {
            return Err(unsafe_scope().into());
        }
        let namespace = format!("refs/remotes/{remote}/");
        if !self
            .reader
            .run(
                &self.root,
                &["check-ref-format", &format!("{namespace}HEAD")],
            )
            .await?
            .success
        {
            return Err(unavailable().into());
        }
        let key = format!("remote.{remote}.fetch");
        let config = self
            .reader
            .run(&self.root, &["config", "--null", "--get-all", &key])
            .await?;
        if !config.success {
            return Err(unsafe_scope().into());
        }
        let configured = parse::utf8_with_locale(&config.bytes, locale)?;
        let specs = branch_fetch_specs(&configured, &namespace).ok_or_else(unsafe_scope)?;
        // A negative refspec can make Git report success without updating any ref.
        if let Scope::Activation(branch) = scope
            && tracking_destination(&format!("refs/heads/{branch}"), &configured)
                != Some(format!("{namespace}{branch}"))
        {
            return Err(unsafe_scope().into());
        }
        let symbolic = self
            .reader
            .text(
                &self.root,
                &[
                    "for-each-ref",
                    "--format=%(symref)%09%(refname)",
                    &namespace,
                ],
            )
            .await?;
        if symbolic.lines().any(|entry| {
            entry.split_once('\t').is_none_or(|(target, name)| {
                !target.is_empty()
                    && (name != format!("{namespace}HEAD") || !target.starts_with(&namespace))
            })
        }) {
            return Err(unsafe_scope().into());
        }
        self.store
            .ensure_git_hooks_allowed(
                &self.reader,
                &self.root,
                self.before.head.as_deref().unwrap_or("HEAD"),
                REF_HOOKS,
                locale,
            )
            .await?;
        self.recheck().await?;
        let args = [
            "fetch",
            "--atomic",
            "--no-tags",
            "--no-prune",
            "--no-prune-tags",
            "--no-recurse-submodules",
            "--no-write-fetch-head",
            "--no-auto-maintenance",
            "--no-write-commit-graph",
            "--refmap=",
            "--",
            remote,
        ];
        let mut args = args.to_vec();
        let refspec;
        if let Scope::Branch(branch) | Scope::Activation(branch) = scope {
            // An automatic update must fetch exactly the configured upstream. A deleted
            // branch must fail the fetch rather than leave a stale tip eligible to merge.
            self.store.validate_branch_name(&self.root, branch).await?;
            if branch == "HEAD"
                || self
                    .reader
                    .run(
                        &self.root,
                        &["symbolic-ref", "-q", &format!("{namespace}{branch}")],
                    )
                    .await?
                    .code
                    != Some(1)
            {
                return Err(unsafe_scope().into());
            }
            refspec = format!("refs/heads/{branch}:{namespace}{branch}");
            args.push(&refspec);
        } else {
            args.extend(specs);
            // Never update the tracking symbol for the remote's default branch.
            args.push("^refs/heads/HEAD");
        }
        // Network errors may print a configured URL. Do not copy raw stderr into the UI.
        let output = if matches!(scope, Scope::Activation(_) | Scope::BranchList) {
            self.reader.background_fetch(&self.root, &args).await
        } else {
            self.reader.remote(&self.root, &args).await
        };
        if !output.is_ok_and(|output| output.success) {
            self.store
                .clear_remote_verified(&self.target.repository_id, remote);
            return Err(failed().into());
        }
        match scope {
            Scope::Remote | Scope::BranchList => self
                .store
                .mark_remote_verified(&self.target.repository_id, remote),
            Scope::Activation(branch) => {
                self.store
                    .mark_upstream_verified(&self.target.repository_id, remote, branch)
            }
            Scope::Branch(_) => {}
        }
        Ok(LocalGitOutcome::Completed)
    }
}

fn branch_fetch_specs<'a>(configured: &'a str, namespace: &str) -> Option<Vec<&'a str>> {
    let mut positive = false;
    let mut specs = Vec::new();
    for spec in configured.split_terminator('\0') {
        if spec.is_empty() || spec.chars().any(|ch| ch.is_whitespace() || ch.is_control()) {
            return None;
        }
        if let Some(excluded) = spec.strip_prefix("^refs/heads/") {
            if excluded.is_empty() || excluded.contains(':') {
                return None;
            }
        } else {
            let (src, dst) = spec.strip_prefix('+').unwrap_or(spec).split_once(':')?;
            let src = src.strip_prefix("refs/heads/")?;
            let dst = dst.strip_prefix(namespace)?;
            // Require the normal branch-to-tracking-ref mapping. Git validates
            // the remaining ref syntax; local branch and tag destinations are never passed.
            if src.is_empty() || src != dst || src.contains(':') || dst == "HEAD" {
                return None;
            }
            positive = true;
        }
        specs.push(spec);
    }
    positive.then_some(specs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_branch_mappings_only_in_the_selected_remote_namespace() {
        let namespace = "refs/remotes/origin/";
        let normal = "+refs/heads/*:refs/remotes/origin/*\0^refs/heads/private/*\0";
        assert_eq!(branch_fetch_specs(normal, namespace).unwrap().len(), 2);
        for bad in [
            "+refs/heads/*:refs/heads/*\0",
            "+refs/tags/*:refs/tags/*\0",
            "+refs/heads/*:refs/remotes/other/*\0",
            "+refs/heads/*:refs/remotes/origin/custom/*\0",
            "^refs/heads/private/*\0",
            "+refs/heads/main:refs/remotes/origin/HEAD\0",
        ] {
            assert!(branch_fetch_specs(bad, namespace).is_none(), "{bad}");
        }
    }
}
