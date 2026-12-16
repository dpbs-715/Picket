//! Remote tracking, fetch, and merge conflict verification localization.

use crate::i18n::{LanguageKind, tr};

pub const fn remote_bind_busy(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Wait for the current Git task to finish before connecting a remote.",
        "请等当前 Git 任务完成后再绑定远程仓库。",
    )
}

pub const fn remote_list_unavailable(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Could not read the repository's remote settings.",
        "无法读取此仓库的远程设置。",
    )
}

pub const fn remote_already_configured(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "This repository already has a remote. Picket did not change it.",
        "这个仓库已经配置了远程，Picket 没有覆盖它。",
    )
}

pub const fn remote_invalid_binding_url(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Enter a repository HTTPS or SSH address without a password or token.",
        "请输入仓库的 HTTPS 或 SSH 地址，不要在地址中包含密码或令牌。",
    )
}

pub const fn remote_bind_failed(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Could not save the remote. Check the repository's Git configuration and try again.",
        "无法保存远程地址。请检查仓库的 Git 配置后重试。",
    )
}

pub const fn remote_push_hook_unavailable(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Could not prepare the Git pre-push check. No push was made.",
        "无法准备 Git pre-push 检查。本次未推送。",
    )
}

pub const fn remote_first_push_verify_failed(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Could not verify the branch at the confirmed remote. Check the connection and retry.",
        "无法核对已确认远端上的分支。请检查连接后重试。",
    )
}

pub const fn remote_push_scope_changed(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "The branch or its latest commit has changed. Check the current branch before pushing.",
        "分支或最新提交已变化。请核对当前分支后再推送。",
    )
}

pub const fn remote_retry_destination_changed(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "The original remote address or upstream branch has changed or cannot be verified. No push was made. Restore the original destination before retrying.",
        "原远程地址或上游分支已变化，或无法核实。本次未推送，请恢复原推送目标后再重试。",
    )
}

pub const fn remote_push_address_changed(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "The confirmed remote address has changed or is no longer configured. No push was made.",
        "已确认的远程地址已改变或不再存在。本次未推送。",
    )
}

pub const fn remote_confirm_existing_address(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "A remote is already configured. Confirm the matching fetch and push address of one configured remote. Picket did not change it.",
        "此仓库已有远程。请输入某个已有远程相同的拉取和推送地址进行确认，Picket 不会覆盖它。",
    )
}

pub const fn remote_missing_tracking_ref_error(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "There is no local record of the remote branch to compare with",
        "本机没有可供比较的远程分支记录",
    )
}

pub const fn remote_detached_head_reason(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "No local branch is currently checked out",
        "当前没有切换到任何本地分支",
    )
}

pub const fn remote_no_remotes_configured_reason(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "This repository has no remote configured",
        "此仓库还没有设置远程仓库地址",
    )
}

pub const fn remote_no_upstream_configured_reason(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "The current branch has no associated remote branch",
        "当前分支还没有关联的远程分支",
    )
}

pub fn remote_fetch_failed_error(locale: LanguageKind, remote: &str, detail: &str) -> String {
    match locale {
        LanguageKind::En => format!("Cannot connect to remote {remote} to fetch refs ({detail})"),
        LanguageKind::Zh => format!("无法连接远端 {remote} 拉取最新引用（{detail}）"),
    }
}

pub fn remote_rewound_history_reason(locale: LanguageKind, display: &str) -> String {
    match locale {
        LanguageKind::En => format!(
            "Remote branch {display} was rewritten non-fast-forward; automatic rebase could rewrite published commits and was paused. Inspect remote history manually."
        ),
        LanguageKind::Zh => format!(
            "检测到远端分支 {display} 的历史发生非快进重写，直接自动变基可能改写已发布提交；已暂停，请在核对远端历史后手动处理。"
        ),
    }
}

pub const fn remote_merge_commit_reason(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Local commits to rebase include a merge commit; paused automatic rebase to avoid flattening branch history.",
        "待变基的本地提交中包含合并提交（merge commit），为避免扁平化改写分支历史已暂停自动变基。",
    )
}

pub fn remote_published_on_other_ref_reason(
    locale: LanguageKind,
    short_oid: &str,
    other_ref: &str,
) -> String {
    match locale {
        LanguageKind::En => format!(
            "Local commit {short_oid} already exists on remote ref {other_ref}; paused automatic rebase to avoid rewriting published history."
        ),
        LanguageKind::Zh => format!(
            "本地提交 {short_oid} 已存在于远端引用 {other_ref} 中，为防止改写已发布历史已暂停自动变基。"
        ),
    }
}

pub fn remote_conflict_leftover_markers_error(locale: LanguageKind, path: &str) -> String {
    match locale {
        LanguageKind::En => {
            format!("Merged result for {path} still contains conflict markers; refused to write")
        }
        LanguageKind::Zh => format!("模型对 {path} 的合并结果仍残留冲突标记，已拒绝写入"),
    }
}

pub fn remote_conflict_unauthorized_file_error(locale: LanguageKind, path: &str) -> String {
    match locale {
        LanguageKind::En => format!("Blocked unauthorized file modification request: {path}"),
        LanguageKind::Zh => format!("拦截到未授权的文件修改请求：{path}"),
    }
}

pub fn remote_conflict_empty_result_error(locale: LanguageKind, path: &str) -> String {
    match locale {
        LanguageKind::En => format!(
            "Model returned empty content for {path}; refused to overwrite the conflicted file"
        ),
        LanguageKind::Zh => format!("模型对 {path} 返回了空内容，已拒绝覆盖原冲突文件"),
    }
}

pub const fn remote_branch_fallback(locale: LanguageKind) -> &'static str {
    tr(locale, "remote branch", "远端分支")
}

pub const fn remote_rebase_submodule_error(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "The upstream changes a submodule pointer, or a local commit adds, removes, or replaces a submodule. Picket paused to keep submodule checkouts intact; continue in Git / IDE.",
        "远端修改了子模块指针，或本地提交新增、删除或替换了子模块。为保留子模块目录，Picket 已暂停，请在 Git 或 IDE 中处理。",
    )
}

pub fn remote_rebase_local_submodule_error(locale: LanguageKind, path: &str) -> String {
    match locale {
        LanguageKind::En => format!(
            "Cannot safely rebase with the current changes at {path}. Picket can keep an unstaged submodule version change only when the submodule has no file changes."
        ),
        LanguageKind::Zh => format!(
            "暂不能带着 {path} 的当前变更自动变基。Picket 只能保留尚未暂存的子模块版本变化，且子模块内不能有未提交的文件改动。"
        ),
    }
}

pub const fn remote_conflict_changed(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "This rebase or its conflicts have changed. Check Git and refresh before continuing.",
        "变基任务或冲突已变化。请先核对 Git 状态，刷新后再继续。",
    )
}

pub const fn remote_rebase_scope_changed_error(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "The current branch or local changes changed while checking the remote; no rebase was started. Refresh and try again.",
        "检查远端期间，当前分支或本地变更发生了变化。未开始变基，请刷新后重试。",
    )
}
