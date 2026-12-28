use super::{
    CommandDecision, flag_value, has_flag, has_short_flag_char, is_protected_ref_arg,
    is_valid_verified_lease,
};

// `reflog` defaults to `show`. Never pass output redirection, external programs or
// maintenance operations through the diagnostic entry point.
fn read_only_reflog(args: &[String]) -> bool {
    let mut args = args.iter().map(String::as_str).peekable();
    match args.peek().copied() {
        Some("show" | "list" | "exists") => {
            args.next();
        }
        Some("delete" | "drop" | "expire" | "write") => return false,
        _ => {}
    }
    while let Some(arg) = args.next() {
        if arg == "-n" || arg == "--max-count" {
            if args.next().is_none_or(|n| n.parse::<u32>().is_err()) {
                return false;
            }
        } else if arg.starts_with('-')
            && !matches!(
                arg,
                "--" | "--all"
                    | "--oneline"
                    | "--no-abbrev"
                    | "--abbrev-commit"
                    | "--no-color"
                    | "--no-patch"
                    | "--shortstat"
                    | "--stat"
                    | "--name-only"
                    | "--name-status"
                    | "--relative-date"
                    | "--decorate"
                    | "--no-decorate"
                    | "--reverse"
                    | "-g"
                    | "-p"
            )
            && ![
                "--date=",
                "--format=",
                "--pretty=",
                "--max-count=",
                "--since=",
                "--until=",
                "--grep-reflog=",
                "--skip=",
            ]
            .iter()
            .any(|prefix| arg.starts_with(prefix))
            && !arg
                .strip_prefix("-n")
                .or_else(|| arg.strip_prefix('-'))
                .is_some_and(|count| count.parse::<u32>().is_ok())
        {
            return false;
        }
    }
    true
}

/// The ordinary action policy includes operations such as fetch, which can
/// update refs. A diagnostic conversation needs local inspection only.
pub(crate) fn is_local_inspection(args: &[String]) -> bool {
    let Some((command, rest)) = args.split_first() else {
        return false;
    };
    if rest.iter().any(|arg| {
        let flag = arg.split('=').next().unwrap_or_default();
        flag.starts_with("--")
            && flag.len() > 2
            && [
                "--output",
                "--ext-diff",
                "--textconv",
                "--open-files-in-pager",
                "--no-index",
            ]
            .iter()
            .any(|name| name.starts_with(flag))
    }) {
        return false;
    }
    match command.as_str() {
        "status" | "log" | "diff" | "show" | "rev-parse" | "rev-list" | "ls-files"
        | "merge-base" | "for-each-ref" | "show-ref" | "reflog" | "diff-tree" => true,
        "branch" | "tag" => rest.iter().all(|arg| {
            matches!(
                arg.as_str(),
                "-a" | "-v"
                    | "-vv"
                    | "-r"
                    | "-l"
                    | "--list"
                    | "--all"
                    | "--remotes"
                    | "--show-current"
            )
        }),
        "remote" => rest.is_empty() || rest == ["-v"] || rest == ["--verbose"],
        _ => false,
    }
}

pub fn classify_git_command(args: &[String]) -> CommandDecision {
    if args.is_empty() {
        return CommandDecision::DenyRedline {
            code: "empty_args",
            reason: "Git command arguments cannot be empty.".into(),
        };
    }
    if args.iter().any(|arg| arg.contains('\0')) {
        return CommandDecision::DenyRedline {
            code: "invalid_nul",
            reason: "Git command arguments cannot contain NUL bytes.".into(),
        };
    }

    // Parse leading global git flags before the subcommand.
    let mut idx = 0usize;
    while idx < args.len() && args[idx].starts_with('-') {
        let flag = args[idx].as_str();
        match flag {
            "--no-pager" | "--no-optional-locks" | "--literal-pathspecs" => {
                idx += 1;
            }
            "-c" | "--config-env" | "--git-dir" | "--work-tree" | "--exec-path" | "-C" => {
                return CommandDecision::DenyRedline {
                    code: "forbidden_git_global_flag",
                    reason: format!(
                        "Global Git override flag `{flag}` is forbidden; commands always run inside the active worktree with Picket's security policy."
                    ),
                };
            }
            other
                if other.starts_with("--git-dir=")
                    || other.starts_with("--work-tree=")
                    || other.starts_with("--exec-path=")
                    || other.starts_with("-c")
                    || other.starts_with("-C") =>
            {
                return CommandDecision::DenyRedline {
                    code: "forbidden_git_global_flag",
                    reason: format!(
                        "Global Git override flag `{other}` is forbidden inside controlled `run_git`."
                    ),
                };
            }
            _ => {
                return CommandDecision::DenyRedline {
                    code: "unknown_git_global_flag",
                    reason: format!("Unsupported global Git flag before subcommand: `{flag}`."),
                };
            }
        }
    }

    let Some(subcommand) = args.get(idx).map(String::as_str) else {
        return CommandDecision::DenyRedline {
            code: "missing_subcommand",
            reason: "Missing Git subcommand.".into(),
        };
    };
    let rest = &args[idx + 1..];

    match subcommand {
        // Isolated staging/commit requests are routed to the scoped transfer owner before
        // classification. Never run these as raw commands in the original checkout.
        "add" | "commit" | "stage" | "rm" | "mv" => CommandDecision::DenyRedline {
            code: "use_commit_exact_scope",
            reason: format!(
                "`git {subcommand}` is blocked in `run_git` to protect partial staging, unselected files, and Local Keep. Use the `commit_exact_scope` tool for local commits instead."
            ),
        },

        // Permanent destructive redlines:
        "reset" => {
            if has_flag(rest, "--hard") || has_flag(rest, "--merge") || has_flag(rest, "--keep") {
                CommandDecision::DenyRedline {
                    code: "destructive_reset",
                    reason: "`git reset --hard/--merge/--keep` is permanently blocked to prevent discarding user changes.".into(),
                }
            } else {
                CommandDecision::Write
            }
        }
        "clean" => {
            if has_flag(rest, "--force") || has_short_flag_char(rest, 'f') {
                CommandDecision::DenyRedline {
                    code: "destructive_clean",
                    reason: "`git clean -f` is permanently blocked to prevent deleting untracked user files.".into(),
                }
            } else if has_flag(rest, "--dry-run") || has_short_flag_char(rest, 'n') {
                CommandDecision::ReadOnly
            } else {
                CommandDecision::DenyRedline {
                    code: "destructive_clean",
                    reason: "`git clean` without `--dry-run` is permanently blocked.".into(),
                }
            }
        }
        "restore" => {
            if rest
                .iter()
                .any(|a| a == "." || a == "--worktree" || a == "-W")
            {
                CommandDecision::DenyRedline {
                    code: "destructive_restore",
                    reason:
                        "Discarding working-tree edits via `git restore` is permanently blocked."
                            .into(),
                }
            } else {
                CommandDecision::DenyRedline {
                    code: "destructive_restore",
                    reason: "`git restore` is blocked in `run_git` to preserve working-tree and index edits.".into(),
                }
            }
        }
        "reflog" if read_only_reflog(rest) => CommandDecision::ReadOnly,
        "filter-branch" | "filter-repo" | "gc" | "prune" | "reflog" | "credential" => {
            CommandDecision::DenyRedline {
                code: "forbidden_git_maintenance",
                reason: format!(
                    "`git {subcommand}` is permanently blocked in controlled `run_git`."
                ),
            }
        }
        "config" => {
            if has_flag(rest, "--global") || has_flag(rest, "--system") {
                return CommandDecision::DenyRedline {
                    code: "forbidden_global_config",
                    reason: "Modifying global or system Git configuration is permanently blocked."
                        .into(),
                };
            }
            let is_read = has_flag(rest, "--get")
                || has_flag(rest, "--get-all")
                || has_flag(rest, "--get-regexp")
                || has_flag(rest, "--list")
                || has_short_flag_char(rest, 'l');
            if is_read {
                CommandDecision::ReadOnly
            } else {
                CommandDecision::Write
            }
        }

        // Read-only inspection subcommands:
        "status" | "diff" | "log" | "rev-list" | "rev-parse" | "show" | "ls-files"
        | "ls-remote" | "describe" | "shortlog" | "merge-base" | "for-each-ref" | "name-rev"
        | "cat-file" | "diff-tree" | "show-ref" | "symbolic-ref" | "check-ignore" => {
            if subcommand == "symbolic-ref"
                && rest.iter().filter(|a| !a.starts_with('-')).count() > 1
            {
                return CommandDecision::DenyRedline {
                    code: "forbidden_symbolic_ref_write",
                    reason: "Mutating symbolic refs directly is blocked.".into(),
                };
            }
            CommandDecision::ReadOnly
        }

        "fetch" => {
            if has_flag(rest, "--force") || has_short_flag_char(rest, 'f') {
                return CommandDecision::Write;
            }
            CommandDecision::ReadOnly
        }

        "remote" => {
            let sub = rest.first().map(String::as_str).unwrap_or("");
            if sub.is_empty() || matches!(sub, "-v" | "--verbose" | "show" | "get-url") {
                CommandDecision::ReadOnly
            } else {
                CommandDecision::Write
            }
        }

        "branch" => {
            let has_delete = has_flag(rest, "--delete")
                || has_short_flag_char(rest, 'd')
                || has_short_flag_char(rest, 'D');
            if has_delete {
                if rest
                    .iter()
                    .filter(|a| !a.starts_with('-'))
                    .any(|a| is_protected_ref_arg(a))
                {
                    return CommandDecision::DenyRedline {
                        code: "protected_branch_delete",
                        reason: "Deleting protected local branch `main`/`master` is permanently blocked.".into(),
                    };
                }
                return CommandDecision::Write;
            }
            let has_rename_or_force = has_flag(rest, "--move")
                || has_flag(rest, "--copy")
                || has_flag(rest, "--force")
                || has_flag(rest, "--set-upstream-to")
                || has_flag(rest, "--unset-upstream")
                || has_short_flag_char(rest, 'm')
                || has_short_flag_char(rest, 'M')
                || has_short_flag_char(rest, 'c')
                || has_short_flag_char(rest, 'C')
                || has_short_flag_char(rest, 'f');
            if has_rename_or_force {
                return CommandDecision::Write;
            }
            let is_read_only = rest.is_empty()
                || has_flag(rest, "--list")
                || has_flag(rest, "--all")
                || has_flag(rest, "--remotes")
                || has_flag(rest, "--show-current")
                || has_flag(rest, "--contains")
                || has_flag(rest, "--merged")
                || has_flag(rest, "--no-merged")
                || has_short_flag_char(rest, 'l')
                || has_short_flag_char(rest, 'a')
                || has_short_flag_char(rest, 'r')
                || has_short_flag_char(rest, 'v');
            if is_read_only {
                CommandDecision::ReadOnly
            } else {
                CommandDecision::Write
            }
        }

        "tag" => {
            let has_delete = has_flag(rest, "--delete") || has_short_flag_char(rest, 'd');
            if has_delete {
                return CommandDecision::Write;
            }
            let has_force = has_flag(rest, "--force") || has_short_flag_char(rest, 'f');
            if has_force {
                return CommandDecision::Write;
            }
            let is_read_only = rest.is_empty()
                || has_flag(rest, "--list")
                || has_flag(rest, "--verify")
                || has_flag(rest, "--contains")
                || has_flag(rest, "--points-at")
                || has_flag(rest, "--sort")
                || has_short_flag_char(rest, 'l')
                || has_short_flag_char(rest, 'n')
                || has_short_flag_char(rest, 'v');
            if is_read_only {
                CommandDecision::ReadOnly
            } else {
                // Creating a new lightweight or annotated tag (e.g. `git tag v0.2.0` or `git tag -a v0.2.0 -m "..."`)
                CommandDecision::Write
            }
        }

        "switch" | "checkout" => {
            if has_flag(rest, "--force")
                || has_flag(rest, "--discard-changes")
                || has_short_flag_char(rest, 'f')
                || rest.iter().any(|a| a == "--" || a == ".")
            {
                return CommandDecision::DenyRedline {
                    code: "destructive_checkout",
                    reason: format!(
                        "`git {subcommand}` with `--force`, `--discard-changes`, or file pathspecs (`--` / `.`) is permanently blocked to prevent discarding user edits."
                    ),
                };
            }
            CommandDecision::Write
        }

        "push" => {
            if has_flag(rest, "--mirror") || has_flag(rest, "--prune") {
                return CommandDecision::DenyRedline {
                    code: "destructive_push",
                    reason: "`git push --mirror` and `--prune` are permanently blocked.".into(),
                };
            }
            let has_raw_force = has_flag(rest, "--force")
                || has_short_flag_char(rest, 'f')
                || rest.iter().any(|a| a.starts_with('+') && a.len() > 1);
            if has_raw_force {
                return CommandDecision::DenyRedline {
                    code: "forbidden_force_push",
                    reason: "Force-pushing (`--force` / `-f` / `+refspec`) is permanently blocked. Only verified `--force-with-lease=<non-protected-ref>:<40-hex-sha>` is permitted.".into(),
                };
            }
            if has_flag(rest, "--force-with-lease") {
                let Some(lease_val) = flag_value(rest, &["--force-with-lease"]) else {
                    return CommandDecision::DenyRedline {
                        code: "unverified_force_with_lease",
                        reason: "Bare `--force-with-lease` without an explicit `<ref>:<40-hex-sha>` is permanently blocked.".into(),
                    };
                };
                if !is_valid_verified_lease(lease_val) {
                    return CommandDecision::DenyRedline {
                        code: "unverified_force_with_lease",
                        reason: "Refused `--force-with-lease`: requires `<non-protected-ref>:<40-char-hex-sha>`.".into(),
                    };
                }
            }
            let has_delete = has_flag(rest, "--delete")
                || has_short_flag_char(rest, 'd')
                || rest.iter().any(|a| a.starts_with(':') && a.len() > 1);
            if has_delete && rest.iter().any(|a| is_protected_ref_arg(a)) {
                return CommandDecision::DenyRedline {
                    code: "protected_branch_delete",
                    reason: "Deleting remote `main`/`master` is permanently blocked.".into(),
                };
            }
            CommandDecision::Write
        }

        "worktree" => {
            let sub = rest.first().map(String::as_str).unwrap_or("");
            match sub {
                "" | "list" => CommandDecision::ReadOnly,
                "remove" => {
                    if has_flag(rest, "--force") || has_short_flag_char(rest, 'f') {
                        CommandDecision::DenyRedline {
                            code: "destructive_worktree_remove",
                            reason: "`git worktree remove --force` is permanently blocked. Use `manage_submit_worktree(op=\"remove\")` after verifying cleanliness.".into(),
                        }
                    } else {
                        CommandDecision::Write
                    }
                }
                _ => CommandDecision::Write,
            }
        }

        "stash" => {
            let sub = rest.first().map(String::as_str).unwrap_or("");
            if matches!(sub, "list" | "show") {
                CommandDecision::ReadOnly
            } else if matches!(sub, "drop" | "clear") {
                CommandDecision::DenyRedline {
                    code: "destructive_stash",
                    reason: "`git stash drop/clear` is permanently blocked to avoid losing stashed user work.".into(),
                }
            } else {
                CommandDecision::Write
            }
        }

        _ => CommandDecision::Write,
    }
}
