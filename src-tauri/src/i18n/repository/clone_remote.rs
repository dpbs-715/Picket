use crate::i18n::{LanguageKind, tr};

pub(crate) const fn clone_picker_title(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Choose Where to Save the Repository",
        "选择仓库的保存位置",
    )
}

pub(crate) const fn clone_choose_parent(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Choose the save location again.",
        "请重新选择保存位置。",
    )
}

pub(crate) const fn clone_invalid_folder_name(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Enter a single folder name, not a path.",
        "请输入一个文件夹名，而不是路径。",
    )
}

pub(crate) const fn clone_destination_exists(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "That folder already exists. Choose a different name, or use Open Local Repository to open it.",
        "该文件夹已存在。请换个名称；如果要打开已有仓库，请使用「打开本机仓库」。",
    )
}

pub(crate) const fn clone_active(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "A repository clone is already running.",
        "已有仓库正在克隆。",
    )
}

pub(crate) const fn clone_request_reused(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "This clone request was already used. Check the destination before trying again.",
        "这次克隆请求已处理。请检查保存位置后再试。",
    )
}

pub(crate) const fn clone_write_failed(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Could not save the repository here. Check permissions and available space, or choose another folder.",
        "无法保存仓库。请检查目录权限和可用空间，或换一个保存位置。",
    )
}

pub(crate) const fn clone_download_failed(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Could not download the repository. Check the address, network connection, and your local Git credentials.",
        "无法下载仓库。请检查仓库地址、网络和本机 Git 凭据。",
    )
}

pub(crate) const fn clone_access_failed(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Git could not authenticate or verify the remote. Check repository access and your local Git or SSH settings.",
        "Git 无法通过认证或验证远端。请检查仓库权限及本机 Git 或 SSH 设置。",
    )
}

pub(crate) const fn clone_timed_out(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Git stopped reporting progress. Check the connection and try again.",
        "Git 长时间没有返回进度。请检查连接后重试。",
    )
}

pub(crate) const fn clone_checkout_failed(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "Could not check out the default branch. Check that the remote has a valid default branch and does not require external Git filters.",
        "无法检出默认分支。请检查远端的默认分支是否有效，以及仓库是否依赖外部 Git 过滤器。",
    )
}

pub(crate) const fn clone_open_target_changed(locale: LanguageKind) -> &'static str {
    tr(
        locale,
        "The cloned folder changed. Use Open Local Repository to select it again.",
        "克隆后的文件夹已变化。请通过「打开本机仓库」重新选择。",
    )
}
