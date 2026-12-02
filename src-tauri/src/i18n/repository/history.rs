use crate::i18n::LanguageKind;

pub fn history_invalid_query(locale: LanguageKind) -> &'static str {
    match locale {
        LanguageKind::En => "Enter a shorter, single-line commit search.",
        LanguageKind::Zh => "请输入较短的单行提交搜索词。",
    }
}

pub fn history_read_failed(locale: LanguageKind) -> &'static str {
    match locale {
        LanguageKind::En => "Could not read the local commit history.",
        LanguageKind::Zh => "无法读取本地提交历史。",
    }
}

pub fn history_ref_unavailable(locale: LanguageKind) -> &'static str {
    match locale {
        LanguageKind::En => {
            "This branch is no longer available locally. Choose another branch or refresh."
        }
        LanguageKind::Zh => "本机已没有这个分支。请选择其他分支或刷新。",
    }
}

pub fn history_changed(locale: LanguageKind) -> &'static str {
    match locale {
        LanguageKind::En => "The local history changed. Refresh before loading more commits.",
        LanguageKind::Zh => "本地提交历史已变化，请刷新后再加载更多。",
    }
}

pub fn history_commit_unavailable(locale: LanguageKind) -> &'static str {
    match locale {
        LanguageKind::En => "This commit is not available in the local repository.",
        LanguageKind::Zh => "本地仓库中无法读取该提交。",
    }
}

pub fn history_comparison_unavailable(locale: LanguageKind) -> &'static str {
    match locale {
        LanguageKind::En => "The local repository is missing data needed to compare this commit.",
        LanguageKind::Zh => "本地仓库缺少比较这次提交所需的数据。",
    }
}

pub fn history_file_unavailable(locale: LanguageKind) -> &'static str {
    match locale {
        LanguageKind::En => "This file is not part of the selected commit's changes.",
        LanguageKind::Zh => "这次提交没有改动该文件。",
    }
}
