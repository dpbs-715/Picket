# Picket

English · [简体中文](README.zh-CN.md)

A macOS companion for committing code and running local services alongside your IDE.

<img src="assets/screenshots/en/workbench-main.png" alt="Picket Git workbench" width="360" />

- **C-Push** splits, commits, and pushes the changes you select. Use **Local Keep** to leave local-only files out by default.
- **Custom Actions** run repeatable Git tasks like code review and release preparation.
- **Run** starts and stops local services and streams their logs. **Compact Mode** keeps quick controls close at hand.

## Install

Requires **macOS 14+ on Apple Silicon**. Download the DMG from [GitHub Releases](https://github.com/dpbs-715/Picket/releases), open it, and drag Picket into Applications.

The ad-hoc signed test build needs one Terminal command before first launch.

```bash
xattr -dr com.apple.quarantine /Applications/Picket.app
```

To use C-Push, add a model in **Settings → Models**.

## Run from source

Requires Xcode Command Line Tools, Node.js `24.17.0`, pnpm `10.28.1`, and [rustup](https://rustup.rs/).

```bash
git clone https://github.com/dpbs-715/Picket.git
cd Picket
pnpm install --frozen-lockfile
pnpm desktop dev
```

Use `pnpm desktop build` to create the app in `src-tauri/target/release/bundle/macos/`. See [AGENTS.md](AGENTS.md) for development and verification commands.

[MIT License](LICENSE)
