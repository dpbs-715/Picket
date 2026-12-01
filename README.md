<p align="center">
  <img src="src-tauri/icons/icon.png" alt="Picket" width="88" height="88" />
</p>

<h1 align="center">Picket</h1>

<p align="center">
  <strong>A macOS desktop Git Agent &amp; lightweight local service runner that sits quietly beside your IDE.</strong>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  macOS 14+ (Apple Silicon) · MIT License · English &amp; 简体中文 · System / Dark / Light Themes
</p>

---

**Picket** handles the repetitive last mile of daily Git and local development without taking over your editor. Pick the exact files you want to ship and click **C-Push** — an isolated **Pi Core** agent reads only your authorized diff, splits cohesive changes into clean Conventional Commits, commits strictly within scope, and pushes.

Beyond committing, switch the Split Button to repository-bound **Custom Actions** (`dcr` review, multi-stage `submit`, PR review, release tagging) or flip to the built-in **Run** view to start, monitor, and stop local dev servers and microservices in the background.

<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/screenshots/en/workbench-main.png" alt="Picket Main Workbench showing Git/Run tabs, exact-scope selection, Local Keep, on-demand prompt, and C-Push Split Button" width="360" /><br />
      <sub><strong>Main Workbench</strong> · Exact-scope selection, Local Keep, on-demand prompt &amp; C-Push</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/screenshots/en/workbench-review.png" alt="Picket Unified Message Sheet displaying structured code review findings with one-click IDE jump and in-place follow-up" width="360" /><br />
      <sub><strong>Unified Message Sheet</strong> · Structured findings, IDE jump &amp; in-place follow-up</sub>
    </td>
  </tr>
</table>

## Highlights

| Area | What Picket Gives You |
| --- | --- |
| **Exact-Scope Git** | One-click **C-Push** split commits, zero `.git/index` pollution, repository-wide **Local Keep**, List / Tree views, IDEA-style branches &amp; lossless **Pull &amp; Rebase** |
| **Actions &amp; Skills** | Shared interactive **Message Sheet**, per-repo **Custom Actions** with cross-repo sync, 3-mode **Action Approval**, and 8 offline Git skills |
| **Local Run Services** | Zero-LLM **`Git \| Run`** view, multi-module **AI Project Scan**, native `$SHELL` &amp; Shared Env, PGID process-group cleanup, and an independent tabbed **Run Logs** window |
| **Native macOS UX** | Floating **Compact Mode** (`400 × ~86`) with top-bar double-click toggle, menu bar residency popover, external IDE diff handoff, and Touch ID key reveal |

---

## Core Capabilities

### 1. Exact-Scope C-Push & Git Safety

- **One-click C-Push**: Analyzes only checked files on demand, groups cohesive changes into Conventional Commits, writes concise commit messages, and pushes — pausing only when a real decision is required. Add quick constraints (e.g. *"commit locally without pushing"*) via the on-demand prompt icon beside **C-Push**.
- **Zero `.git/index` pollution**: Checkboxes control Picket's commit scope without silently running `git add` or `git reset`. Partially staged files commit only their staged hunks by default; unselected staged files and unstaged IDE drafts remain byte-for-byte intact.
- **Local Keep**: Drag or right-click local-only edits (such as `.env.local`) into **Local Keep** to exclude them from **Select All**, **C-Push**, and **Custom Actions** across every worktree of the repository — without touching `.gitignore`, `.git/info/exclude`, `skip-worktree`, or `assume-unchanged`.
- **Clean workspace navigation & recovery**: Switch between **List View** and **Directory Tree View** (with tri-state folder selection), manage local/remote branches and linked worktrees from an IDEA-style menu with live external sync, run lossless **Pull & Rebase**, **Retry Push** without re-committing, and resolve conflicts via explicitly authorized Agent merge or external IDE handoff. **Sync Status** distinguishes uncommitted file changes from commits waiting to be pushed, and labels counts based only on local records.

### 2. Unified Action Engine, Custom Actions & Git Skills

- **Interactive Message Sheet**: **C-Push**, **Custom Actions**, and **Pull & Rebase** share one session protocol, zero-token host recovery handoff, and floating **Message Sheet** supporting 7 native theme-adaptive UI blocks (safe Markdown, callouts, facts, IDE-clickable findings, checklists, collapsible code wells, file chips) plus in-place follow-up steering. When collapsed, progress and completion update in the same summary row. C-Push keeps the footer controls aligned when it completes, and the clean-worktree heading stays centered as the pending-push hint clears.
- **Custom Actions with cross-repo sync**: Switch the footer **Split Button** (in both Full and Compact Mode) to any per-repository Custom Action — usable even on a clean working tree. Configure actions manually or draft them in natural language with Picket, then selectively sync to other registered repositories on save.
- **3-mode Action Approval**: Control write-command confirmation globally in **Settings → General** (**`Ask`** · **`Auto`** · **`Always Allow`**). Decision questions still pause for your input, and hard safety redlines (no force-push, no destructive resets) remain permanently enforced. In Auto, routine steps such as pushing the source branch for a requested PR proceed directly. Picket asks at execution time for high-risk commands. Plain comment API requests scoped to the same repository can run like the corresponding comment command. Local session history counts agent question cards separately from Picket's execution confirmation cards for each new custom action run.
- **Guarded CLI tools & Git Skills**: Reuses your local `gh` / `glab` login with isolated `submit` worktrees and cold-restart restoration. The session history records Git and platform CLI durations and short failure categories. Picket bounds command cleanup even if a background process keeps an output pipe open. Picket backs up and cleans verified local duplicates before removing the source branch. In Always Allow, verified cleanup proceeds directly. When confirmation is required after a two-stage merge, local cleanup and remote branch deletion share one card. A merged development branch can pass Git's safe deletion check against the verified target while the original checkout stays in place. If the branch is already gone, it can use the first merge target when both the submitted commit and exact file contents are verifiable. Ships with 8 offline Git skills (`commit`, `push`, `cpush`, `dcr`, `create-issues`, `create-pr`, `review-pr`, `submit`) that can be toggled or hot-synced from custom repositories in **Settings → Skills**.

<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/screenshots/en/workbench-light.png" alt="Picket Light Theme with Directory Tree View and Custom Action Split Button switcher" width="360" /><br />
      <sub><strong>Light Theme &amp; Custom Actions</strong> · Directory tree view &amp; Split Button switcher</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/screenshots/en/workbench-run.png" alt="Picket Local Run Services tab showing Running Now pin bar, Spring Boot and Vite services, port chips, collapsible groups, Shared Env, and AI Scan" width="360" /><br />
      <sub><strong>Local Run Services</strong> · Running Now pin bar, clickable ports, groups &amp; AI Scan</sub>
    </td>
  </tr>
</table>

### 3. Local Run Services & Independent Run Logs

- **`Git | Run` dual view (zero LLM at runtime)**: Start and stop frontend dev servers, Spring Boot / backend APIs, microservices, and repo scripts (up to 64 commands per repository) completely independent of Git write locks, complete with 12 built-in SVG runtime icons, live last-line previews, and clickable `localhost` port chips.
- **Multi-module AI Project Scan**: One-click read-only scan across single-package and multi-module workspaces (Maven / Spring Cloud, Gradle, pnpm/npm/yarn workspaces, Cargo, Go `go.work`, `Makefile`, `scripts/`). Large repos automatically gain a **Running Now** pin bar, collapsible groups, and instant filter — or manage commands manually offline.
- **Native `$SHELL` environment & clean PGID teardown**: Inherits your login shell environment (`nvm`, `fnm`, `volta`, `mise`, `pyenv`, `cargo`, Homebrew) without ever injecting Picket API keys. Supports repo-level **Shared Env** (setting `JAVA_HOME` automatically prepends `<JAVA_HOME>/bin` to `PATH`) plus per-command overrides. Each service runs in its own Unix process group (`PGID`) so stopping, cancelling startup, restarting, or quitting tears down the entire child process tree cleanly.
- **Independent pop-out Run Logs window**: Dedicated, reusable native window with closable tabs, streaming UTF-8-safe bounded logs, clickable `localhost` links, clear/stop controls, and native macOS window dragging and zoom. Closing a tab or either window keeps background services running. Click a command’s **Logs** button to reopen its tab.

<table>
  <tr>
    <td align="center" valign="middle" width="60%">
      <img src="assets/screenshots/en/run-logs-window.png" alt="Picket independent pop-out Run Logs window with tabbed services, clickable localhost port chip, and colorized live logs" width="430" /><br />
      <sub><strong>Independent Run Logs Window</strong> · Multi-service tabs, clickable <code>localhost</code> links &amp; live logs</sub>
    </td>
    <td align="center" valign="middle" width="40%">
      <img src="assets/screenshots/en/tray-popover.png" alt="Picket macOS menu bar tray popover showing live Running Services with Stop controls and prioritized repository status" width="245" /><br />
      <sub><strong>Menu Bar Residency</strong> · Live Running Services &amp; prioritized multi-repo status</sub>
    </td>
  </tr>
</table>

### 4. Pinned Compact Mode & Native macOS Experience

- **Compact Mode & top-bar double-click**: Double-click the blank top bar of the main window (or click the toolbar toggle) to switch smoothly between **Full Mode** (`400 × 700`) and **Compact Mode** (`400 × ~86` 2-row floating bar). Pin independently to float above windows across macOS Desktop Spaces, and open quick drawers for projects, branches, remote sync, files, Custom Actions, or Run services without expanding.
- **Operation feedback**: Short receipts appear above the footer in Full Mode or in the existing status row in Compact Mode. Long errors can be expanded for details without opening the action session drawer.
- **Menu bar background residency**: Closing the main window hides Picket quietly to the top menu bar (no Dock icon clutter) while active sessions and local Run services keep running. The menu bar popover surfaces live running services (jump straight to logs or one-click **Stop**) and prioritized repository statuses, folding clean idle repos when more than five are open.
- **Adaptive polish & quiet updates**: Instant **English / 简体中文** switching, **System / Dark / Light** themes synced across the animated launch splash, main workbench, menu bar popover, and Run Logs window, auto-detected IDE diff handoff, unfocused-only macOS attention notifications, and Ed25519-signed in-app updates (**Settings → About & Updates**). A manual update check waits for the result of any automatic check already in progress.

<table>
  <tr>
    <td align="center" valign="middle" width="50%">
      <img src="assets/screenshots/en/compact-bar.png" alt="Picket Pinned Compact Mode floating 2-row bar with live Run quick-trigger, Stop control, C-Push Split Button, and Expand/Pin/Settings toolbar" width="360" /><br />
      <sub><strong>Pinned Compact Mode</strong> · Floating 2-row bar (<code>400 × ~86</code>) with live Run &amp; Split Button</sub>
    </td>
    <td align="center" valign="middle" width="50%">
      <img src="assets/screenshots/en/compact-drawer.png" alt="Picket Pinned Compact Mode with the Run services quick drawer expanded" width="360" /><br />
      <sub><strong>Quick Drawers</strong> · Start/stop services, toggle files, switch branches/actions, or pull &amp; rebase</sub>
    </td>
  </tr>
</table>

---

## Daily Workflow

1. **Open**: Launch Picket and add any local Git repository — linked worktrees and external editor changes stay in sync automatically.
2. **Scope**: Normal changes are checked by default. Uncheck unfinished work, switch to **Tree View** to toggle whole folders, or drag local-only edits into **Local Keep**. Double-click any file to view its diff in your IDE.
3. **Run or guide *(optional)***: Flip to **Run** to start local services, click the compact prompt icon beside **C-Push** for one-off instructions, or switch the Split Button to a Custom Action.
4. **Ship**: Click **C-Push** (or your selected Custom Action). Picket splits, commits, syncs, and pushes — notifying you only when a decision, rebase conflict, or push retry needs attention.

---

## Supported Providers & External IDEs

### Model Providers

Configure each provider connection once (base URL &amp; API key), then fetch remote models or add child models on demand.

| Provider | Default API Format | Notes |
| --- | --- | --- |
| **Anthropic** | Anthropic Messages (`/v1/messages`) | API key isolated in `~/.picket/credentials.json` (`0600`) |
| **OpenAI** | OpenAI Responses (`/responses`) | Also supports Chat Completions |
| **DeepSeek** | OpenAI Chat Completions (`/chat/completions`) | API key isolated in `~/.picket/credentials.json` (`0600`) |
| **Ollama (Local)** | OpenAI Chat Completions (`/chat/completions`) | Local endpoint (e.g. `http://127.0.0.1:11434/v1`), no API key required |
| **Custom Compatible** | Configurable | Supports OpenAI Chat Completions, OpenAI Responses, and Anthropic Messages |

### External IDEs

Auto-detected on macOS with per-repository preference: **IntelliJ IDEA**, **RustRover**, **WebStorm**, **Visual Studio Code**, and **Cursor**.

---

## Security & Privacy

- **Isolated `~/.picket/` persistence**: Local state uses a `0700` directory and `0600` atomic files. API keys live exclusively in `~/.picket/credentials.json` keyed by connection ID — never written to `models.json`, session history, logs, or frontend state.
- **Touch ID / password key reveal**: Viewing a saved full API key requires macOS device authentication (**Touch ID** or login password) and clears from memory after 30 seconds or when the window loses focus.
- **Zero hidden credentials**: Starts clean with zero repositories and zero models; never imports shell API keys or external developer logins into the AI sidecar.
- **Rust-controlled execution**: Every Git write, file edit, and local verification command is validated and executed by the native Rust layer — models never run unrestricted shell commands against your repo.
- **Local auth reuse**: Push, fetch, and `gh` / `glab` operations reuse your existing local Git and CLI authentication without extra account sign-in.

---

## Installation & Building from Source

> **System Requirements**: **macOS 14.0+ on Apple Silicon (`arm64`)**.

### Option 1: Download Prebuilt Release

Download the latest `.dmg` from [GitHub Releases](https://github.com/dpbs-715/Picket/releases). Open the disk image and follow the arrow to drag Picket into Applications. For the ad-hoc signed test builds, run this once before launching:

```bash
xattr -dr com.apple.quarantine /Applications/Picket.app
```

### Option 2: Run or Build from Source

**Prerequisites**:
- macOS 14.0+ on Apple Silicon (`arm64`) &amp; Xcode Command Line Tools (`xcode-select --install`)
- [Node.js](https://nodejs.org/) `24.17.0` and [pnpm](https://pnpm.io/) `10.28.1`
- [Rust](https://rustup.rs/) `1.100.0` via `rustup` (pinned in [rust-toolchain.toml](rust-toolchain.toml))

```bash
git clone https://github.com/dpbs-715/Picket.git
cd Picket
pnpm install --frozen-lockfile

# Run in desktop development mode
pnpm desktop dev

# Build the standalone macOS .app bundle
pnpm desktop build
```

The packaged app is written to `src-tauri/target/release/bundle/macos/Picket.app`.

---

## Architecture & Development

Built with **Tauri 2 (Rust)**, **React 19 + TypeScript**, and an isolated **Pi Core** sidecar process:

- `src/` — React workbench UI, Compact Mode, menu bar Tray Popover, independent Run Logs window, and `src/desktop/` typed IPC layer.
- `shared/` — Shared IPC protocols and Rust-generated TypeScript contracts (`shared/generated/`, synced via `pnpm protocol:sync`).
- `agent/` — Bundled Pi Core sidecar runtime, execution profiles, tool loop guards, and built-in Git skills.
- `src-tauri/` — Native Rust desktop coordinator for Git reads/writes, unified Action sessions, local Run process groups, window motion, menu bar tray, isolated credentials, and signed in-app updates.

Verification commands (see [AGENTS.md](AGENTS.md) for full architecture guidelines and invariants):

```bash
pnpm check                  # Protocol sync check, TypeScript typecheck, Vitest, Rust fmt/clippy & tests
pnpm ui:verify              # Headless Chrome UI interaction & layout regression suite
pnpm package:verify --ui    # End-to-end verification against the packaged macOS .app bundle
```

## License

Released under the [MIT License](LICENSE).
