use crate::i18n::LanguageKind;

pub(crate) fn transfer_question(
    locale: LanguageKind,
    base: &str,
    paths: &str,
) -> (&'static str, String, &'static str, &'static str) {
    match locale {
        LanguageKind::En => (
            "Conflicting changes",
            format!(
                "Applying your selection to {base} found conflicts in:\n{paths}\nAllow the Agent to resolve only these conflicts and continue in isolation? Your original drafts stay unchanged."
            ),
            "Let Picket resolve and continue",
            "Pause for manual review",
        ),
        LanguageKind::Zh => (
            "提交时遇到代码冲突",
            format!(
                "将所选改动应用到 {base} 时，以下文件有冲突：\n{paths}\n是否让 Agent 仅解决这些冲突并在隔离工作树中继续？原始草稿不会改动。"
            ),
            "让 Picket 解决并继续",
            "暂停，手动检查",
        ),
    }
}

pub(crate) fn transfer_paused(locale: LanguageKind, paths: &str) -> String {
    match locale {
        LanguageKind::En => format!(
            "Submission paused: {paths}. The group was not transferred. Review the files or send instructions below to resume. Picket will recheck the inputs and ask before resolving conflicts."
        ),
        LanguageKind::Zh => format!(
            "提交已暂停：{paths}。本组尚未转入隔离工作树。可以先检查文件，或在下方输入要求继续。Picket 会重新核对改动，解决冲突前会再次询问。"
        ),
    }
}

pub(crate) struct InsertionCopy {
    pub title: &'static str,
    pub question: String,
    pub target_first: &'static str,
    pub selected_first: &'static str,
    pub stop: &'static str,
}

pub(crate) fn insertion_copy(
    locale: LanguageKind,
    path: &str,
    line: usize,
    target: usize,
    selected: usize,
) -> InsertionCopy {
    match locale {
        LanguageKind::En => InsertionCopy {
            title: "Insertion order",
            question: format!(
                "{path}:{line}\nThe target adds {target} line(s) at the same position as your {selected} line(s). Which goes first in the isolated worktree? Your original file stays unchanged."
            ),
            target_first: "Target first, then selected lines",
            selected_first: "Selected lines first, then target",
            stop: "Stop and review",
        },
        LanguageKind::Zh => InsertionCopy {
            title: "选择插入顺序",
            question: format!(
                "{path}:{line}\n目标分支新增了 {target} 行，你选中的改动也在同一位置新增了 {selected} 行。隔离工作树里先放哪一段？原文件不会改动。"
            ),
            target_first: "先放目标分支，再放我的改动",
            selected_first: "先放我的改动，再放目标分支",
            stop: "暂停，先检查文件",
        },
    }
}

pub(crate) fn updated(locale: LanguageKind, branch: &str, head: &str) -> String {
    match locale {
        LanguageKind::En => format!("Fast-forwarded {branch} to {head}."),
        LanguageKind::Zh => format!("已将 {branch} 快进至 {head}。"),
    }
}

pub(crate) fn current(locale: LanguageKind, branch: &str) -> String {
    match locale {
        LanguageKind::En => format!("{branch} is already up to date."),
        LanguageKind::Zh => format!("{branch} 已是最新。"),
    }
}

pub(crate) fn skipped(locale: LanguageKind, reason: &str) -> String {
    match locale {
        LanguageKind::En => format!("Automatic fast-forward skipped: {reason}"),
        LanguageKind::Zh => format!("已跳过自动快进：{reason}"),
    }
}

pub(crate) fn failed(locale: LanguageKind, reason: &str) -> String {
    match locale {
        LanguageKind::En => format!("Automatic fast-forward failed: {reason}"),
        LanguageKind::Zh => format!("自动快进失败：{reason}"),
    }
}

pub(crate) fn check_branch(locale: LanguageKind) -> &'static str {
    match locale {
        LanguageKind::En => "Check the original branch",
        LanguageKind::Zh => "请核对原分支状态",
    }
}

pub(crate) fn unverified(locale: LanguageKind) -> &'static str {
    match locale {
        LanguageKind::En => {
            "The automatic fast-forward could not be verified. The branch may have changed. Refresh and check Git history before taking further action."
        }
        LanguageKind::Zh => {
            "自动快进结果待核实，原分支可能已经更新。请先刷新并核对 Git 历史，再决定下一步。"
        }
    }
}

pub(crate) fn observed_heads(
    locale: LanguageKind,
    branch: &str,
    old: &str,
    target: &str,
    current: &str,
) -> String {
    match locale {
        LanguageKind::En if current == target => format!(
            "{branch} on restore: {current:.10}, the intended target. No update was retried."
        ),
        LanguageKind::Zh if current == target => {
            format!("恢复时 {branch} 已指向目标提交 {current:.10}。未再次执行快进。")
        }
        LanguageKind::En if current == old => format!(
            "{branch} on restore: {current:.10}, the original commit. No update was retried."
        ),
        LanguageKind::Zh if current == old => {
            format!("恢复时 {branch} 仍指向原提交 {current:.10}。未再次执行快进。")
        }
        LanguageKind::En => format!(
            "{branch} on restore: {current:.10}, neither the original commit nor the intended target. No update was retried."
        ),
        LanguageKind::Zh => format!(
            "恢复时 {branch} 指向其他提交 {current:.10}，与原提交和目标提交均不符。未再次执行快进。"
        ),
    }
}

pub(crate) fn retained(locale: LanguageKind, count: usize) -> String {
    match locale {
        LanguageKind::En => format!("Kept {count} local path(s). Automatic fast-forward skipped."),
        LanguageKind::Zh => format!("保留了 {count} 个本地路径，已跳过自动快进。"),
    }
}

pub(crate) fn shared_draft_changed(locale: LanguageKind) -> &'static str {
    match locale {
        LanguageKind::En => {
            "The shared file or its staging no longer matches the original unstaged draft."
        }
        LanguageKind::Zh => "共享文件的内容或暂存状态与最初勾选的草稿不一致。",
    }
}

pub(crate) fn shared_unverified(locale: LanguageKind) -> &'static str {
    match locale {
        LanguageKind::En => "Could not verify every contribution in the same live merge target.",
        LanguageKind::Zh => "无法确认每组提交都已合入同一个目标分支。",
    }
}

pub(crate) fn shared_mismatch(locale: LanguageKind) -> &'static str {
    match locale {
        LanguageKind::En => "The merged file differs from the original shared draft.",
        LanguageKind::Zh => "合并后的文件与最初勾选的共享文件内容不同。",
    }
}

pub(crate) fn branch_absent(locale: LanguageKind, branch: &str) -> String {
    match locale {
        LanguageKind::En => format!("Verified that local branch {branch} is gone."),
        LanguageKind::Zh => format!("已核实本地分支 {branch} 不再存在。"),
    }
}

pub(crate) fn checkout_behind(
    locale: LanguageKind,
    branch: &str,
    head: &str,
    upstream: &str,
) -> String {
    match locale {
        LanguageKind::En => format!(
            "Worktree removed. Local HEAD does not contain {branch} ({head:.10}). Check whether it can fast-forward to {upstream} before deleting the branch."
        ),
        LanguageKind::Zh => format!(
            "临时工作树已移除。本地当前分支还不包含 {branch} 的提交 {head:.10}。请先核对能否快进到 {upstream}，再清理开发分支。"
        ),
    }
}

pub(crate) fn changed_tip(
    locale: LanguageKind,
    branch: &str,
    expected: &str,
    actual: &str,
) -> String {
    match locale {
        LanguageKind::En => format!(
            "Kept local branch {branch}: expected {expected:.10}, found {actual:.10}. Check the new commits before continuing."
        ),
        LanguageKind::Zh => format!(
            "已保留本地分支 {branch}：原提交为 {expected:.10}，当前为 {actual:.10}。请先检查分支上的新改动。"
        ),
    }
}

pub(crate) fn branch_pending(locale: LanguageKind, branch: &str) -> String {
    match locale {
        LanguageKind::En => format!(
            "Local branch {branch} needs checking. Verify its tip and merge before continuing."
        ),
        LanguageKind::Zh => {
            format!("本地分支 {branch} 待清理。请核对分支当前提交和合并结果后再继续。")
        }
    }
}

pub(crate) enum WorktreeBlocker {
    Change,
    Protected,
    Unverified,
    ChangedOutput,
    IndexFlag,
}

impl WorktreeBlocker {
    pub(crate) fn label(&self, locale: LanguageKind) -> &'static str {
        match (self, locale) {
            (Self::Change, LanguageKind::En) => "uncommitted",
            (Self::Change, LanguageKind::Zh) => "未提交改动",
            (Self::Protected, LanguageKind::En) => "protected or unsafe path",
            (Self::Protected, LanguageKind::Zh) => "受保护或路径不安全",
            (Self::Unverified, LanguageKind::En) => "unverified output",
            (Self::Unverified, LanguageKind::Zh) => "无法核实产物来源",
            (Self::ChangedOutput, LanguageKind::En) => "changed after command",
            (Self::ChangedOutput, LanguageKind::Zh) => "命令结束后有改动",
            (Self::IndexFlag, LanguageKind::En) => "hidden index changes possible",
            (Self::IndexFlag, LanguageKind::Zh) => "索引标记可能隐藏改动",
        }
    }
}

pub(crate) fn worktree_files_kept(locale: LanguageKind, root: &str, paths: &str) -> String {
    match locale {
        LanguageKind::En => format!(
            "Kept temporary worktree `{root}`: {paths}. Review and move files you want to keep outside the worktree before retrying. Do not force removal."
        ),
        LanguageKind::Zh => format!(
            "已保留临时工作树 `{root}`：{paths}。请先核对，把需要保留的文件移到工作树外再重试，不要强制删除。"
        ),
    }
}

pub(crate) fn output_backup(locale: LanguageKind, path: &str) -> String {
    match locale {
        LanguageKind::En => format!("Verified command output backup: {path}"),
        LanguageKind::Zh => format!("命令产物已备份并校验：{path}"),
    }
}

pub(crate) fn worktree_pending(locale: LanguageKind, branch: &str) -> String {
    match locale {
        LanguageKind::En => format!(
            "Temporary worktree for {branch} remains. Check for changes, ignored files or locks before continuing."
        ),
        LanguageKind::Zh => {
            format!("{branch} 的临时工作树仍在。请检查未提交改动、忽略文件和锁定状态后再继续。")
        }
    }
}

pub(crate) fn promoted_with_local_changes(locale: LanguageKind, target: &str) -> String {
    match locale {
        LanguageKind::En => format!("Merged into {target} · Local changes retained"),
        LanguageKind::Zh => format!("已合入 {target} · 部分本地改动已保留"),
    }
}

pub(crate) fn retained_title(locale: LanguageKind) -> &'static str {
    match locale {
        LanguageKind::En => "Local changes retained",
        LanguageKind::Zh => "部分本地改动已保留",
    }
}
