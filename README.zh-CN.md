# Picket

[English](README.md) · 简体中文

在 IDE 旁边提交代码、运行本地服务的 macOS 工具。

<img src="assets/screenshots/zh/workbench-main.png" alt="Picket Git 工作台" width="360" />

- **C-Push** 将勾选的改动拆分、提交并推送。放进「本地保留」的文件默认不会提交。
- **自定义按钮**可运行代码审查、发版准备等常用 Git 流程。
- **运行**可以启动、停止本地服务并查看实时日志。常用操作也能在**紧凑模式**里完成。

## 安装

需要 **Apple Silicon Mac，macOS 14 或更新版本**。从 [GitHub Releases](https://github.com/dpbs-715/Picket/releases) 下载并打开 DMG，把 Picket 拖进「应用程序」。

内测包使用临时签名，首次启动前需要在终端执行下面的命令。

```bash
xattr -dr com.apple.quarantine /Applications/Picket.app
```

使用 C-Push 前，先在 **设置 → 模型** 中添加模型。

## 从源码运行

需要 Xcode 命令行工具、Node.js `24.17.0`、pnpm `10.28.1` 和 [rustup](https://rustup.rs/)。

```bash
git clone https://github.com/dpbs-715/Picket.git
cd Picket
pnpm install --frozen-lockfile
pnpm desktop dev
```

用 `pnpm desktop build` 打包，应用会生成在 `src-tauri/target/release/bundle/macos/`。开发和验证命令见 [AGENTS.md](AGENTS.md)。

[MIT 许可证](LICENSE)
