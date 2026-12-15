use crate::i18n::LanguageKind;

pub(crate) enum Text {
    Busy,
    PickParent,
    ParentChanged,
    FolderInvalid,
    DestinationExists,
    BranchMoved,
    BranchOccupied,
    BranchNotMerged,
    WorktreeUnavailable,
    WorktreePrimary,
    WorktreeLocked,
    WorktreeNotClean,
    ServicesRunning,
    CheckoutConfiguration,
    MergeConfiguration,
    MergeNeedsCleanBranch,
    MergeChanged,
    MergeNeedsStagedResolution,
    AbortWouldDiscardEdits,
    IgnoredPathsChanged,
    FetchScope,
    FetchFailed,
    FetchRemoteUnavailable,
    UnsubmittedChanges,
    UpstreamChanged,
    MissingCommits,
    NotFastForward,
    GitFailed,
    ReadBackFailed,
}

pub(crate) fn message(locale: LanguageKind, text: Text) -> &'static str {
    use Text::*;
    let (en, zh) = match text {
        Busy => (
            "Another Git operation is active in this repository. Finish it before managing branches or worktrees.",
            "此仓库还有未完成的 Git 操作。请先处理，再管理分支或工作树。",
        ),
        PickParent => (
            "Choose a parent folder for the new worktree",
            "为新工作树选择父目录",
        ),
        ParentChanged => (
            "Choose the parent folder again. The selected folder has changed or is no longer available.",
            "所选父目录已变化或不可用，请重新选择。",
        ),
        FolderInvalid => (
            "Enter a single valid name for the new worktree folder.",
            "请输入有效的工作树文件夹名称，不能包含路径。",
        ),
        DestinationExists => (
            "The worktree folder already exists or could not be created. Choose an unused location.",
            "工作树目录已存在或无法创建，请选择一个新位置。",
        ),
        BranchMoved => (
            "The selected branch has changed or no longer exists. Refresh and review the operation again.",
            "所选分支已变化或不存在。请刷新后重新确认。",
        ),
        BranchOccupied => (
            "That branch is checked out in a worktree. Switch that directory to another branch or remove the linked worktree first.",
            "该分支已在某个工作树中检出。请先切换那个目录的分支，或移除关联工作树。",
        ),
        BranchNotMerged => (
            "The selected branch has commits not contained in the current branch. Picket did not delete it.",
            "所选分支还有未合入当前分支的提交，Picket 没有删除它。",
        ),
        WorktreeUnavailable => (
            "Only an accessible, unlocked linked worktree on a local branch can be removed.",
            "只能移除可访问、未锁定、且检出在本地分支上的关联工作树。",
        ),
        WorktreePrimary => (
            "The primary checkout cannot be removed as a linked worktree.",
            "主工作目录不能作为关联工作树移除。",
        ),
        WorktreeLocked => (
            "Git has locked this worktree. Unlock it in your IDE or terminal and refresh before removing it.",
            "Git 已锁定这个工作树。请在 IDE 或终端解锁，再刷新后移除。",
        ),
        WorktreeNotClean => (
            "The worktree contains changes, untracked or ignored files, or submodules. Move or finish that work before removing the directory.",
            "工作树里有变更、未跟踪文件、忽略文件或子模块。请先处理这些内容，再移除目录。",
        ),
        ServicesRunning => (
            "Stop the services running in this worktree before removing its directory.",
            "请先停止此工作树中的运行服务，再移除目录。",
        ),
        CheckoutConfiguration => (
            "This checkout uses conditional Git configuration or sparse checkout. Use your IDE or terminal for this operation.",
            "此仓库使用条件 Git 配置或稀疏检出，请在 IDE 或终端执行此操作。",
        ),
        MergeConfiguration => (
            "Git is configured with custom merge options, external drivers, hooks, or signing. Use your IDE or terminal to run this merge with that configuration.",
            "此仓库配置了自定义合并选项、外部驱动、钩子或签名。请到 IDE 或终端按该配置执行合并。",
        ),
        MergeNeedsCleanBranch => (
            "Merge into a local branch with no uncommitted changes, including Local Keep files.",
            "请切到干净的本地分支再合并；本地保留文件的改动也算未提交变更。",
        ),
        MergeChanged => (
            "This merge no longer matches the original operation. Refresh and inspect Git before continuing.",
            "当前合并已与原操作不一致，请刷新并核对 Git 状态后再继续。",
        ),
        MergeNeedsStagedResolution => (
            "Resolve the conflicts and stage the resolved files in your IDE. Keep unrelated changes out of the merge.",
            "请在 IDE 中解决冲突并暂存解决结果。不要暂存与合并无关的改动。",
        ),
        AbortWouldDiscardEdits => (
            "Files changed after the merge paused. Picket will not discard those edits. Save them before aborting in your IDE or terminal.",
            "合并暂停后文件又有改动。Picket 不会丢弃它们；请先保存这些改动，再在 IDE 或终端中取消合并。",
        ),
        IgnoredPathsChanged => (
            "Local ignored paths changed during the safety check. Refresh before merging.",
            "合并检查期间，本地忽略文件的路径发生了变化。请刷新后再试。",
        ),
        FetchScope => (
            "This remote uses a custom fetch mapping. Use your IDE or terminal to fetch it without changing Picket's branch-only scope.",
            "这个远程仓库使用了自定义的获取规则。Picket 只更新远程分支记录，请使用 IDE 或终端获取。",
        ),
        FetchFailed => (
            "Could not fetch this remote. Check the connection, remote address and Git sign-in, then refresh before trying again.",
            "无法获取远程更新。请检查网络、远程地址和 Git 登录状态，刷新后再试。",
        ),
        FetchRemoteUnavailable => (
            "This remote is no longer available. Refresh the repository and choose a configured remote.",
            "此远程仓库已不可用。请刷新后选择已配置的远程仓库。",
        ),
        UnsubmittedChanges => (
            "There are still changes outside Local Keep or local submodule changes.",
            "仍有本地保留以外的改动，或子模块有本地变更。",
        ),
        UpstreamChanged => (
            "The original branch has no matching upstream on the recorded remote.",
            "原分支没有跟踪本次提交所在远端的同名分支。",
        ),
        MissingCommits => (
            "Could not verify every submission commit in the upstream history.",
            "无法在上游分支中确认本次提交的全部记录。",
        ),
        NotFastForward => (
            "The local branch has commits not on the upstream. No commits were rebased.",
            "本地分支有上游尚未包含的提交，无法快进，未执行变基。",
        ),
        GitFailed => (
            "Git did not complete the operation. Refresh before retrying.",
            "Git 未完成操作，请先刷新核对再重试。",
        ),
        ReadBackFailed => (
            "Refresh to verify the result in Git. Picket did not retry or undo the operation.",
            "请刷新核对 Git 的实际结果。Picket 没有重试或回滚。",
        ),
    };
    match locale {
        LanguageKind::En => en,
        LanguageKind::Zh => zh,
    }
}

pub(crate) fn worktree_removal_paths(locale: LanguageKind, paths: &[String]) -> String {
    let summary = message(locale, Text::WorktreeNotClean);
    if paths.is_empty() {
        return summary.into();
    }
    let files = paths.join("\n");
    match locale {
        LanguageKind::En => format!("{summary}\n\nBlocking paths (up to 4):\n{files}"),
        LanguageKind::Zh => format!("{summary}\n\n阻止移除的路径（最多显示 4 个）：\n{files}"),
    }
}

pub(crate) fn ignored_overlap(locale: LanguageKind, path: &str) -> String {
    match locale {
        LanguageKind::En => {
            format!("Merging would overwrite a local path: {path}. Move it before merging.")
        }
        LanguageKind::Zh => format!("合并会覆盖本地路径 {path}。请先移开该文件或目录，再合并。"),
    }
}
