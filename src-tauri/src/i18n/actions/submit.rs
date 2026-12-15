use crate::i18n::LanguageKind;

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
        LanguageKind::En => format!("Automatic fast-forward did not complete: {reason}"),
        LanguageKind::Zh => format!("自动快进未完成：{reason}"),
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

pub(crate) fn retained_title(locale: LanguageKind) -> &'static str {
    match locale {
        LanguageKind::En => "Local changes retained",
        LanguageKind::Zh => "部分本地改动已保留",
    }
}
