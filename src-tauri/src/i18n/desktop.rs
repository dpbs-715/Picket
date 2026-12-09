//! Main window, folder picker, and menu bar tray localization.

use super::{LanguageKind, tr};

pub const fn picker_busy(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "A repository is already being opened or created; please wait",
        "正在打开或新建仓库，请稍候",
    )
}

pub const fn main_window_unavailable(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Workbench window is unavailable",
        "工作台窗口不可用",
    )
}

pub const fn select_folder_to_open_title(locale: LanguageKind) -> &'static str {
    tr(locale, "Select a Folder to Open", "选择要打开的文件夹")
}

pub const fn select_local_repository_to_create_title(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Select a Folder to Initialize as a Git Repository",
        "选择要初始化为 Git 仓库的文件夹",
    )
}

pub const fn initialize_selected_folder_title(locale: LanguageKind) -> &'static str {
    tr(locale, "Initialize this folder?", "初始化这个文件夹？")
}

pub fn initialize_selected_folder_message(locale: LanguageKind, path: &str) -> String {
    match locale {
        LanguageKind::En => format!(
            "This folder is not a Git repository:\n\n{path}\n\nPicket will create .git and open the repository without modifying, staging, or committing your files."
        ),
        LanguageKind::Zh => format!(
            "这个文件夹还不是 Git 仓库：\n\n{path}\n\nPicket 会创建 .git 后打开仓库，不会修改、暂存或提交现有文件。"
        ),
    }
}

pub const fn initialize_and_open(locale: LanguageKind) -> &'static str {
    tr(locale, "Initialize and Open", "初始化并打开")
}

pub const fn cancel_repository_picker(locale: LanguageKind) -> &'static str {
    tr(locale, "Cancel", "取消")
}

pub const fn picker_incomplete(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Directory selection did not complete; please reopen",
        "目录选择未完成，请重新打开",
    )
}

pub const fn picker_must_be_local_dir(locale: LanguageKind) -> &'static str {
    tr(locale, "Please select a local directory", "请选择本机目录")
}

pub const fn tray_tooltip_needs_decision(locale: LanguageKind) -> &'static str {
    tr(locale, "Picket · Needs decision", "Picket · 待你决定")
}

pub const fn tray_tooltip_conflict(locale: LanguageKind) -> &'static str {
    tr(locale, "Picket · Merge conflict", "Picket · 有代码冲突")
}

pub const fn tray_tooltip_push_failed(locale: LanguageKind) -> &'static str {
    tr(locale, "Picket · Push failed", "Picket · 推送失败")
}

pub const fn tray_tooltip_running(locale: LanguageKind) -> &'static str {
    tr(locale, "Picket · C-Push running", "Picket · 正在执行")
}

pub fn tray_tooltip_changed_repos(locale: LanguageKind, count: usize) -> String {
    match locale {
        LanguageKind::En => {
            if count == 1 {
                "Picket · 1 repository with changes".into()
            } else {
                format!("Picket · {count} repositories with changes")
            }
        }
        LanguageKind::Zh => format!("Picket · {count} 个仓库有变更"),
    }
}

pub const fn tray_tooltip_update_available(locale: LanguageKind) -> &'static str {
    tr(locale, "Picket · Update available", "Picket · 发现新版本")
}
