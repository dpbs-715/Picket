//! Custom Actions execution, generation, and approval prompt localization.

pub(crate) mod command;
pub(crate) mod submit;

use super::{LanguageKind, tr};

pub const fn checkpoint_save_failed(locale: LanguageKind) -> &'static str {
    match locale {
        LanguageKind::En => {
            "Picket could not save the recovery record. Completed operations were not rolled back. Check Git and any remote changes before retrying."
        }
        LanguageKind::Zh => {
            "无法保存恢复记录。已完成的操作未回滚，请核对 Git 和远端的实际状态后再重试。"
        }
    }
}

pub const fn action_cpush_busy_error(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "A custom action is currently running in this repository; wait for it to finish before starting C-Push.",
        "当前仓库有自定义按钮正在执行，请等待完成或取消后再使用 C-Push。",
    )
}

pub const fn action_pull_busy_error(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "A custom action is currently running in this repository; wait for it to finish before pulling.",
        "当前仓库有自定义按钮正在执行，请等待完成后再拉取变基。",
    )
}

pub const fn action_already_running_error(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Another custom action is already running in this repository.",
        "当前仓库已有自定义动作正在执行，请等待其完成或先取消。",
    )
}

pub const fn action_cpush_active_error(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "A C-Push operation is already active in this repository; wait for it to finish first.",
        "当前仓库有正在进行的 C-Push 操作，请完成后再运行自定义按钮。",
    )
}

pub const fn action_empty_fields_error(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Custom action label and prompt must not be empty.",
        "自定义按钮名称和指令不能为空。",
    )
}

pub const fn action_link_unavailable(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "This link is invalid or no longer available in this action.",
        "链接无效，或已不在此次动作的结果中。",
    )
}

pub const fn action_link_open_failed(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Could not open the link in your default browser.",
        "无法在默认浏览器中打开此链接。",
    )
}

pub const fn action_question_inactive_error(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "This interactive question is no longer active.",
        "该交互问题已结束或被取消。",
    )
}

pub const fn action_question_settled_error(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "The action has already settled; response could not be delivered.",
        "任务已终止，无法投递回答。",
    )
}

pub const fn action_create_empty_request_error(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Please describe the workflow you want this button to perform.",
        "请先描述你想要创建的自定义按钮流程。",
    )
}

pub const fn action_tier2_header(locale: LanguageKind) -> &'static str {
    tr(locale, "Run this command?", "要运行这条命令吗？")
}

pub const fn action_tier2_edit_header(locale: LanguageKind) -> &'static str {
    tr(locale, "Edit this file?", "要修改这个文件吗？")
}

pub const fn action_tier2_create_header(locale: LanguageKind) -> &'static str {
    tr(locale, "Create this file?", "要新建这个文件吗？")
}

pub fn action_write_command_details(
    locale: LanguageKind,
    directory: &str,
    command: &str,
    reason: Option<&str>,
) -> String {
    let target = match locale {
        LanguageKind::En => format!("Working directory: {directory}\nCommand: {command}"),
        LanguageKind::Zh => format!("工作目录：{directory}\n命令：{command}"),
    };
    match reason {
        Some(reason) => format!("{target}\n{reason}"),
        None => target,
    }
}

pub fn action_write_file_details(locale: LanguageKind, directory: &str, path: &str) -> String {
    match locale {
        LanguageKind::En => format!("Working directory: {directory}\nFile: {path}"),
        LanguageKind::Zh => format!("工作目录：{directory}\n文件：{path}"),
    }
}

pub const fn action_tier2_approve_label(locale: LanguageKind) -> &'static str {
    tr(locale, "Run command", "运行命令")
}

pub const fn action_tier2_edit_approve_label(locale: LanguageKind) -> &'static str {
    tr(locale, "Apply edit", "修改文件")
}

pub const fn action_tier2_create_approve_label(locale: LanguageKind) -> &'static str {
    tr(locale, "Create file", "新建文件")
}

pub const fn action_tier2_cancel_label(locale: LanguageKind) -> &'static str {
    tr(locale, "Skip this step", "跳过这一步")
}

pub fn action_preparing_label(locale: LanguageKind, action_label: &str) -> String {
    match locale {
        LanguageKind::En => format!("Preparing \"{action_label}\""),
        LanguageKind::Zh => format!("准备执行「{action_label}」"),
    }
}

pub const fn action_analyzing_desc(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Analyzing repository context and running controlled tools…",
        "正在分析仓库上下文并按需执行受控工具…",
    )
}

pub const fn action_started_label(locale: LanguageKind) -> &'static str {
    tr(locale, "Picket started", "Picket 已开始执行")
}

pub const fn action_resuming_label(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Received your response, resuming…",
        "已收到你的选择，正在继续执行…",
    )
}

pub fn action_installed_cli_label(locale: LanguageKind, tool: &str) -> String {
    match locale {
        LanguageKind::En => format!("Installed {tool}"),
        LanguageKind::Zh => format!("已安装 {tool}"),
    }
}

pub fn action_pushed_remote_label(locale: LanguageKind, remote_branch: &str) -> String {
    match locale {
        LanguageKind::En => format!("Pushed to {remote_branch}"),
        LanguageKind::Zh => format!("已推送至 {remote_branch}"),
    }
}

pub fn action_completed_title(locale: LanguageKind, action_label: &str) -> String {
    match locale {
        LanguageKind::En => format!("{action_label} completed"),
        LanguageKind::Zh => format!("{action_label} 已完成"),
    }
}

pub const fn action_cancelled_summary(locale: LanguageKind) -> &'static str {
    tr(locale, "Custom action cancelled.", "已取消本次自定义动作。")
}

pub const fn action_create_inspecting_label(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Inspecting repository context and built-in skills…",
        "正在探测当前仓库上下文与内置技能…",
    )
}

pub const fn action_create_needs_input_label(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Picket needs your input on a few details",
        "Picket 需要你确认几个细节",
    )
}

pub const fn action_create_drafting_label(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Drafting button configuration…",
        "正在根据你的选择生成按钮草稿…",
    )
}

pub fn action_interrupted_title(locale: LanguageKind, action_label: &str) -> String {
    match locale {
        LanguageKind::En => format!("{action_label} interrupted"),
        LanguageKind::Zh => format!("{action_label} 已中断"),
    }
}

pub fn action_interrupted_summary(locale: LanguageKind, action_label: &str) -> String {
    match locale {
        LanguageKind::En => format!(
            "\"{action_label}\" was interrupted before finishing. Created Issues, branches, and PRs were preserved; click the button again to reconcile remote state and resume from the next incomplete step."
        ),
        LanguageKind::Zh => format!(
            "「{action_label}」上次未执行完已中断，已创建的 Issue、分支和 PR 均已保留；再次点击按钮将自动对账远端状态并从断点续跑。"
        ),
    }
}

pub fn action_edited_file_label(locale: LanguageKind, path: &str) -> String {
    match locale {
        LanguageKind::En => format!("Edited {path}"),
        LanguageKind::Zh => format!("已修改 {path}"),
    }
}

pub fn action_created_file_label(locale: LanguageKind, path: &str) -> String {
    match locale {
        LanguageKind::En => format!("Created {path}"),
        LanguageKind::Zh => format!("已新建 {path}"),
    }
}

pub(crate) struct SubmitCleanupCopy {
    pub title: &'static str,
    pub confirmation: &'static str,
    pub local: &'static str,
    pub local_question: &'static str,
    pub remote: &'static str,
    pub remote_question: &'static str,
    pub clean: &'static str,
    pub delete: &'static str,
    pub keep: &'static str,
}

pub(crate) fn submit_cleanup_copy(locale: LanguageKind) -> SubmitCleanupCopy {
    match locale {
        LanguageKind::En => SubmitCleanupCopy {
            title: "Merged",
            confirmation: "Waiting for cleanup confirmation",
            local: "Local changes",
            local_question: "Back up and clean verified duplicates? After merging back, Picket will fast-forward the original branch if safe, without rebasing or touching Local Keep edits.",
            remote: "Remote branches",
            remote_question: "Delete these merged development branches?",
            clean: "Back up and clean",
            delete: "Delete branches",
            keep: "Keep",
        },
        LanguageKind::Zh => SubmitCleanupCopy {
            title: "已合并",
            confirmation: "等待清理确认",
            local: "本地改动",
            local_question: "是否备份并清理已核实的重复改动？合并回原分支后，Picket 会在安全时自动快进，不变基，也不改动本地保留文件。",
            remote: "远端分支",
            remote_question: "要删除这些已合并的开发分支吗？",
            clean: "备份并清理",
            delete: "删除分支",
            keep: "保留",
        },
    }
}

pub(crate) fn submit_cleanup_pending(locale: LanguageKind, target: &str) -> String {
    match locale {
        LanguageKind::En => format!("Merge into {target} recorded. Cleanup pending."),
        LanguageKind::Zh => format!("已记录合入 {target}，待清理"),
    }
}

pub(crate) fn submit_cleanup_continue(locale: LanguageKind) -> &'static str {
    tr(locale, "Continue Cleanup", "继续清理")
}

pub(crate) fn submit_cleanup_skip(locale: LanguageKind) -> &'static str {
    tr(locale, "Keep Files and Branches", "保留文件和分支")
}

pub(crate) fn submit_cleanup_running(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Verifying the merge and checking cleanup",
        "正在核对合并结果和清理范围",
    )
}

pub(crate) fn submit_cleanup_finished(locale: LanguageKind) -> &'static str {
    tr(locale, "Submission cleanup finished", "提交收尾已完成")
}

pub(crate) fn submit_cleanup_keeping_work(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Kept the remaining files and branches",
        "已保留剩余文件和分支",
    )
}

pub(crate) fn submit_cleanup_cancelled(locale: LanguageKind) -> &'static str {
    tr(locale, "Cleanup was paused", "已暂停清理")
}

pub(crate) fn submit_cleanup_unavailable(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Could not verify cleanup for the recorded submission",
        "无法核实这次提交的清理条件",
    )
}

pub(crate) fn submit_cleanup_local_keep(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "A path in this cleanup is now in Local Keep",
        "本次清理涉及后来移入本地保留的文件",
    )
}

pub(crate) fn submit_cleanup_backup(locale: LanguageKind, count: usize, path: &str) -> String {
    match locale {
        LanguageKind::En => format!("Backed up {count} duplicate paths to {path}"),
        LanguageKind::Zh => format!("已将 {count} 个重复路径备份到 {path}"),
    }
}

pub(crate) fn submit_review_failed(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Could not reuse the isolated worktree. Check the reviewed branch, commit SHA and pending changes in both checkouts.",
        "无法复用隔离工作树，请核对已审查的分支、提交号和两边的未提交改动。",
    )
}

pub(crate) fn action_tool_rejection_reason(locale: LanguageKind, code: &str) -> &'static str {
    match code {
        "cross_repo_mismatch" => tr(
            locale,
            "The requested project does not match a configured remote",
            "请求的项目与仓库远端地址不匹配",
        ),
        "missing_head_sha_guard" => tr(
            locale,
            "The reviewed commit SHA is missing. Use --sha for GitLab or --match-head-commit for GitHub.",
            "缺少已审查提交的 SHA。GitLab 用 --sha，GitHub 用 --match-head-commit。",
        ),
        "invalid_head_sha_guard" => tr(
            locale,
            "Use the full 40-character SHA of the reviewed commit, not a short SHA or branch name.",
            "请使用已审查提交的完整 40 位 SHA，不要使用短 SHA 或分支名。",
        ),
        "submit_resolution_changed" => tr(
            locale,
            "The checkout or resolved files changed before commit. Review the current changes first.",
            "提交前工作树或已解决的文件发生了变化，请先核对当前改动。",
        ),
        "submit_group_scope" => tr(
            locale,
            "The isolated worktree contains files outside the selected group",
            "隔离工作树中有超出该组授权范围的文件",
        ),
        "submit_unknown_file_alias" => tr(
            locale,
            "The file alias could not be matched to the files selected for this action",
            "无法在本次勾选的文件中找到这个编号",
        ),
        "use_commit_exact_scope" => tr(
            locale,
            "This Git operation must use Picket's scoped commit tools",
            "此 Git 操作需要使用 Picket 的范围提交工具",
        ),
        "forbidden_destructive_binary" => tr(
            locale,
            "This command is blocked to protect local files and system settings",
            "为保护本地文件和系统设置，已拦截此命令",
        ),
        "destructive_restore" => tr(
            locale,
            "Git restore is blocked to protect working tree and index edits",
            "为保护工作区和暂存区，已拦截 Git restore",
        ),
        _ => tr(
            locale,
            "Picket blocked the operation by policy",
            "Picket 按操作规则拦截了此步骤",
        ),
    }
}

pub(crate) fn action_gitlab_resume_project_unverified(
    locale: LanguageKind,
    iid: Option<u64>,
) -> String {
    let mr = iid.map(|iid| format!(" !{iid}")).unwrap_or_default();
    match locale {
        LanguageKind::En => format!(
            "Could not match the recorded GitLab MR{mr} to a project remote. Action not resumed. Check the project's remote address and try again."
        ),
        LanguageKind::Zh => format!(
            "无法将记录中的 GitLab MR{mr} 与项目远端地址匹配。动作未续跑，请检查远端地址后重试。"
        ),
    }
}

pub(crate) fn action_gitlab_resume_mr_unavailable(locale: LanguageKind, iid: u64) -> String {
    match locale {
        LanguageKind::En => format!(
            "Could not verify the current state of GitLab MR !{iid}. Action not resumed. Check GitLab access and try again."
        ),
        LanguageKind::Zh => format!(
            "无法核实 GitLab MR !{iid} 的当前状态。动作未续跑，请确认能访问 GitLab 后重试。"
        ),
    }
}

pub(crate) fn action_gitlab_resume_mr_changed(locale: LanguageKind, iid: u64) -> String {
    match locale {
        LanguageKind::En => format!(
            "GitLab MR !{iid} no longer matches the recorded submission. Action not resumed. Check the MR's branches and head commit before continuing."
        ),
        LanguageKind::Zh => {
            format!("GitLab MR !{iid} 与记录的提交不符。动作未续跑，请先检查 MR 的分支和最新提交。")
        }
    }
}

pub(crate) fn action_gitlab_resume_mr_pending(locale: LanguageKind, iid: u64) -> String {
    match locale {
        LanguageKind::En => format!(
            "GitLab MR !{iid} is waiting to merge automatically. Action not resumed. Try again after GitLab has processed the merge."
        ),
        LanguageKind::Zh => {
            format!("GitLab MR !{iid} 正在等待自动合并。动作未续跑，请在 GitLab 处理完合并后重试。")
        }
    }
}

pub(crate) fn action_gitlab_resume_mrs_checked(locale: LanguageKind, count: usize) -> String {
    match locale {
        LanguageKind::En => format!("Checked {count} recorded GitLab merge requests"),
        LanguageKind::Zh => format!("已核对 {count} 个记录中的 GitLab MR"),
    }
}

pub(crate) fn action_repeated_rejection(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Action paused. Review the blocker or send instructions below to continue",
        "动作已暂停。请检查以下问题，或在下方补充要求继续",
    )
}

pub(crate) fn cli_permission_denied(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Permission denied for this operation",
        "当前账号无权执行这一步操作",
    )
}

pub(crate) fn action_tool_failed(locale: LanguageKind) -> &'static str {
    tr(locale, "Tool failed", "工具执行失败")
}

pub(crate) fn action_workspace_revision_changed(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "The worktree branch or HEAD changed while preparing this write. No file was written.",
        "准备写入期间，工作树的分支或 HEAD 已变化。没有修改文件。",
    )
}

pub(crate) fn action_output_review_denied(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "The output overwrite conflicts with the task instructions. The file was not changed.",
        "覆盖输出文件与本次任务的要求冲突。没有修改文件。",
    )
}

pub(crate) fn action_replace_output_copy(locale: LanguageKind) -> (&'static str, &'static str) {
    match locale {
        LanguageKind::En => (
            "Replace output file",
            "This replaces the entire ignored file. Picket will not include it in a commit for this action.",
        ),
        LanguageKind::Zh => (
            "替换输出文件",
            "会替换这个被 Git 忽略的文件的全部内容。Picket 不会将它纳入本次动作的提交。",
        ),
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn action_shell_confirmation(
    locale: LanguageKind,
) -> (&'static str, &'static str, &'static str, &'static str) {
    match locale {
        LanguageKind::En => (
            "Allow isolated shell?",
            "Run once",
            "Runs offline on copies of the listed files. It cannot change the project or read other files.",
            "Project files to copy:",
        ),
        LanguageKind::Zh => (
            "允许在隔离环境运行命令？",
            "仅运行这一次",
            "命令只读取下列文件的副本，不联网，不能修改项目或读取其他文件。",
            "要复制的项目文件：",
        ),
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn action_shell_local_keep_input(locale: LanguageKind) -> &'static str {
    tr(locale, "Local Keep", "本地保留")
}

#[cfg(target_os = "macos")]
pub(crate) fn action_shell_no_files(locale: LanguageKind) -> &'static str {
    tr(locale, "None", "无")
}

#[cfg(target_os = "macos")]
pub(crate) fn action_shell_unavailable(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Picket cannot start an isolated shell for this worktree. No command was run.",
        "Picket 无法为当前工作树启动隔离环境，未执行命令。",
    )
}

#[cfg(target_os = "macos")]
pub(crate) fn action_shell_declined(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Isolated shell was not authorized; no command was run.",
        "没有获得隔离执行授权，未执行命令。",
    )
}

pub fn action_tool_status_label(locale: LanguageKind, tool_name: &str, detail: &str) -> String {
    match (locale, tool_name) {
        (LanguageKind::En, "check_cli_env") => "Checking local Git / gh / glab environment".into(),
        (LanguageKind::Zh, "check_cli_env") => "检查本机 Git / gh / glab 环境".into(),
        (LanguageKind::En, "install_platform_cli") => format!("Installing {detail} via Homebrew"),
        (LanguageKind::Zh, "install_platform_cli") => format!("正在通过 Homebrew 安装 {detail}"),
        (LanguageKind::En, "run_git") => format!("Running git {detail}"),
        (LanguageKind::Zh, "run_git") => format!("执行 git {detail}"),
        (LanguageKind::En, "run_platform_cli") => format!("Running {detail}"),
        (LanguageKind::Zh, "run_platform_cli") => format!("执行 {detail}"),
        (LanguageKind::En, "run_repo_command") => format!("Running {detail}"),
        (LanguageKind::Zh, "run_repo_command") => format!("执行 {detail}"),
        (LanguageKind::En, "run_project_shell") => "Running isolated shell".into(),
        (LanguageKind::Zh, "run_project_shell") => "在隔离环境运行命令".into(),
        (LanguageKind::En, "edit_repo_file") => format!("Editing {detail}"),
        (LanguageKind::Zh, "edit_repo_file") => format!("修改 {detail}"),
        (LanguageKind::En, "write_repo_file") => format!("Creating {detail}"),
        (LanguageKind::Zh, "write_repo_file") => format!("新建 {detail}"),
        (LanguageKind::En, "commit_exact_scope") => "Creating exact-scope local commit".into(),
        (LanguageKind::Zh, "commit_exact_scope") => "写入精确范围本地提交".into(),
        (LanguageKind::En, "sync_and_push") => "Syncing and pushing to remote".into(),
        (LanguageKind::Zh, "sync_and_push") => "同步并推送到远端".into(),
        (LanguageKind::En, "read_conflict_file") => format!("Inspecting conflict in {detail}"),
        (LanguageKind::Zh, "read_conflict_file") => format!("查看冲突：{detail}"),
        (LanguageKind::En, "write_conflict_resolution") => {
            format!("Resolving conflict in {detail}")
        }
        (LanguageKind::Zh, "write_conflict_resolution") => format!("解决冲突：{detail}"),
        (LanguageKind::En, "manage_submit_worktree") => {
            format!("Managing isolated worktree ({detail})")
        }
        (LanguageKind::Zh, "manage_submit_worktree") => format!("管理隔离工作树（{detail}）"),
        (LanguageKind::En, "cleanup_submit_duplicates") => {
            "Backing up and cleaning verified local duplicates".into()
        }
        (LanguageKind::Zh, "cleanup_submit_duplicates") => "备份并清理已验证的本地重复改动".into(),
        (LanguageKind::En, "finalize_submit_cleanup") => "Finish submission cleanup".into(),
        (LanguageKind::Zh, "finalize_submit_cleanup") => "处理提交后的清理".into(),
        (LanguageKind::En, "record_action_checkpoint") => "Saving submission checkpoint".into(),
        (LanguageKind::Zh, "record_action_checkpoint") => "记录断点进度".into(),
        (LanguageKind::En, "read_scope_diff") => format!("Reading diff for {detail}"),
        (LanguageKind::Zh, "read_scope_diff") => format!("读取 {detail} 的变更片段"),
        (LanguageKind::En, "handoff_to_recovery") => "Handing off to recovery controls".into(),
        (LanguageKind::Zh, "handoff_to_recovery") => "移交至宿主恢复面板".into(),
        (LanguageKind::En, "read_repo_file") => format!("Reading {detail}"),
        (LanguageKind::Zh, "read_repo_file") => format!("读取 {detail}"),
        (LanguageKind::En, "search_repo") => "Searching repository".into(),
        (LanguageKind::Zh, "search_repo") => "检索仓库代码".into(),
        (LanguageKind::En, "message_user") => "Updating message".into(),
        (LanguageKind::Zh, "message_user") => "更新消息卡片".into(),
        (LanguageKind::En, other) => format!("Running {other}"),
        (LanguageKind::Zh, other) => format!("调用工具 {other}"),
    }
}

pub const fn action_install_label_keyword_zh() -> &'static str {
    "安装"
}
