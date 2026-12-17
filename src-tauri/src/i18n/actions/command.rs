use super::{LanguageKind, action_tool_failed, tr};
use crate::pi_runtime::RepoCommandPurpose;

pub(crate) fn purpose(locale: LanguageKind, purpose: RepoCommandPurpose) -> &'static str {
    match purpose {
        RepoCommandPurpose::Inspect => tr(locale, "Inspect code", "检查代码"),
        RepoCommandPurpose::Test => tr(locale, "Run tests", "运行测试"),
        RepoCommandPurpose::Simulate => tr(locale, "Simulate scenarios", "模拟场景"),
        RepoCommandPurpose::Typecheck => tr(locale, "Check types", "检查类型"),
        RepoCommandPurpose::Lint => tr(locale, "Lint code", "检查代码规范"),
        RepoCommandPurpose::Format => tr(locale, "Formatting", "代码格式"),
        RepoCommandPurpose::Build => tr(locale, "Build project", "构建项目"),
        RepoCommandPurpose::Diagnose => tr(locale, "Diagnose failure", "排查错误"),
        RepoCommandPurpose::Verify => tr(locale, "Verify changes", "验证改动"),
    }
}

pub(crate) fn inline_script(locale: LanguageKind) -> &'static str {
    tr(locale, "Inline script", "内联脚本")
}

pub(crate) fn failure(locale: LanguageKind, code: &str) -> &'static str {
    match code {
        "executableNotFound" => tr(
            locale,
            "Command not found. Check that it is available in your terminal.",
            "找不到此命令，请确认能在终端运行。",
        ),
        "nodeNotFound" => tr(
            locale,
            "This command could not find Node.js on PATH.",
            "此命令在 PATH 中找不到 Node.js。",
        ),
        "moduleNotFound" => tr(
            locale,
            "Module not found. Check dependencies and import paths in this worktree.",
            "找不到模块，请检查当前工作树的依赖和导入路径。",
        ),
        "eslintUnmatchedConfig" => tr(
            locale,
            "ESLint skipped files with no matching configuration and exceeded the warning limit.",
            "ESLint 跳过了没有匹配配置的文件，警告数量超出限制。",
        ),
        "eslintWarningLimit" => tr(
            locale,
            "ESLint exceeded the warning limit.",
            "ESLint 警告数量超出限制。",
        ),
        "syntaxError" => tr(
            locale,
            "Script syntax error (SyntaxError).",
            "脚本语法错误（SyntaxError）。",
        ),
        "referenceError" => tr(
            locale,
            "Invalid reference (ReferenceError).",
            "脚本引用错误（ReferenceError）。",
        ),
        "typeError" => tr(
            locale,
            "Runtime type error (TypeError).",
            "运行时类型错误（TypeError）。",
        ),
        "assertionError" => tr(
            locale,
            "Assertion failed (AssertionError).",
            "断言失败（AssertionError）。",
        ),
        _ => action_tool_failed(locale),
    }
}
