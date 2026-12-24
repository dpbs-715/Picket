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
        "localModuleNotFound" => tr(
            locale,
            "Node.js could not find a local module. Check the working directory and file path.",
            "Node.js 找不到本地模块，请检查执行目录和文件路径。",
        ),
        "importNotFound" => tr(
            locale,
            "Node.js could not resolve an import (ERR_MODULE_NOT_FOUND). Check the package, path and file extension.",
            "Node.js 无法解析导入（ERR_MODULE_NOT_FOUND），请检查依赖、路径和文件扩展名。",
        ),
        "unexpectedDependency" => tr(
            locale,
            "A test encountered an unexpected dependency. Check its imports and mocks.",
            "测试遇到未预期的依赖，请检查导入和模拟依赖。",
        ),
        "unknownLintRule" => tr(
            locale,
            "Unrecognized lint rule. Check the configuration and installed plugins.",
            "检查工具无法识别规则，请核对配置和已安装的插件。",
        ),
        "prettierMismatch" => tr(
            locale,
            "Prettier found formatting differences.",
            "Prettier 检查发现格式差异。",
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
