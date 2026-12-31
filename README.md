<p align="center">
  <img src="src-tauri/icons/icon.png" alt="Picket" width="88" height="88" />
</p>

<h1 align="center">Picket</h1>

<p align="center">
  <strong>A standalone macOS app for managing Git repositories, committing and pushing code, and running local services.</strong>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  macOS 14+ (Apple Silicon) · MIT License · English &amp; 简体中文 · System / Dark / Light Themes
</p>

---

Select the files you want to ship and click **C-Push**. Picket splits the changes into Conventional Commits, writes commit messages, and pushes.

Use **Custom Actions** for recurring Git tasks, or switch to **Run** to manage local services and view their logs.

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
| **Git** | Split commits with **C-Push**, keep local files out by default, and manage branches and worktrees |
| **Actions** | Code review, reusable **Custom Actions**, and built-in Git skills |
| **Local services** | Discover project commands, start and stop services, and follow logs |
| **macOS** | Floating **Compact Mode**, window pinning, and menu bar controls |

---

## Core Capabilities

### 1. Exact-Scope C-Push & Git Safety

- **One-click C-Push**: Analyzes only checked files, groups cohesive changes into Conventional Commits with concise messages, and pushes — pausing only when a real decision is needed. Use the icon beside **C-Push** to add one-off instructions such as *"commit locally without pushing"*.
- **Zero `.git/index` pollution**: Checkboxes control commit scope without silently running `git add` or `git reset`. Partially staged files commit only their staged hunks; unselected staged files and unstaged IDE drafts remain byte-for-byte intact.
- **Local Keep**: Move machine-local edits (such as `.env.local`) into **Local Keep** to exclude them from **Select All**, commits, and reviews across every worktree of the repository — without touching `.gitignore`, `.git/info/exclude`, or index flags.
- **Branches, worktrees & submodules**: Switch repositories and branches with usage-based ranking, search local/remote branches and linked worktrees, create or remove worktrees, merge locally, and select submodule version updates independently of `.gitmodules`. **Fetch Updates** runs immediately for a single remote or as soon as you choose one of several remotes. The branch menu stays open and the cloud icon turns into a spinner until the fetch finishes.
- **Ahead/behind counts**: When you open or switch projects, switch worktrees or branches, or return to the main window, Picket shows local changes first, then fetches only the current branch’s upstream. This also applies to the active project restored at startup. Both Full and Compact Mode reuse a successful check for 30 seconds.
- **Remote branch list**: Opening the branch menu refreshes the tracked remote or the only configured remote. Picket reuses the result for 60 seconds. With multiple remotes and no tracked upstream, choose one manually. **Fetch Updates** bypasses both intervals.
- **No polling**: Automatic checks skip busy repositories, never pull, merge or rebase, and leave local records visible offline. A failed check can retry on the next trigger after 10 seconds.
- **Workspace views, Git Log & safe recovery**: Switch between flat **List View** and tri-state **Directory Tree View**, browse branch commit history and open historical diffs in your IDE via **Git Log**, run lossless **Pull & Rebase**, and **Retry Push** after failures without re-committing. If the remote address or upstream branch changes, Picket keeps the commits local until you restore the original destination.

### 2. Custom Actions, Code Review & Git Skills

- **Extra instructions**: C-Push and Custom Actions lock the editor when you click the button. If the task cannot start, your draft stays editable. Once it starts, the instructions move to the Message Sheet, where you can expand or copy them. They stay with the task through retries, not with the next run. After a failure or cancellation, **Reuse** fills an empty editor without starting another task.
- **Help with a failed pull**: When **Pull & Rebase** fails, the Message Sheet shows the reason. In Compact Mode, click the status to open it. Choose **Let Picket handle it** to start a Pi Core conversation with the error and branch context, or handle it yourself. The Agent can inspect Git, ask questions and request a confirmed pull. It cannot commit, push or overwrite overlapping drafts. Active rebase conflicts still have their own merge and abort choices.
- **Interactive Message Sheet**: Follow **C-Push**, **Custom Actions**, and **Pull & Rebase** in one place. Jump directly from code review findings to your IDE, open Issue/PR/MR links in your browser, or ask follow-up questions in place.
- **Command output**: For Git, platform CLIs, project commands and isolated shell pipelines, the Agent gets short results in full and a head-and-tail preview of long output. It can select a range or search either stream with `read_command_output` in the same run, without repeating a command. For recognized project command failures, Picket points the Agent to the diagnostic line in the retained output. The timeline shows a short explanation or CLI HTTP error status, not the underlying log. Picket drains both streams even when retention fills. Redacted history is temporary (up to 8 MiB per stream, 64 MiB or 128 results per run); missing sections are marked and older results can expire. This does not change Git permissions or the live Run logs.
- **Review checks**: Picket asks the agent to prefer existing tests, batch related checks, and reuse results only when the reviewed inputs match. The timeline shows the reported purpose of project commands and explains recognized failures, including permission errors, without displaying inline scripts or raw output. In long runs it keeps the most recent 30 steps and gives earlier failures priority in the remaining 30 slots.
- **Reusable Custom Actions**: Switch actions from the footer in Full or Compact Mode — even on a clean working tree. Write actions yourself or draft them with Picket, then sync them across selected repositories. Use natural language or a skill command. The agent can carry an authorized edit or formatter result into an isolated submission without asking you to select the file again. Later edits outside the action are not part of that approval.
- **Built-in Git skills & platform CLIs**: Manage 8 built-in Git skills in **Settings → Skills** (including issue creation and isolated-worktree `submit` workflows) that reuse your local `gh` and `glab` sign-ins.
- **Merge help**: Picket asks the Agent to reuse the CLI capability check. Standalone `glab mr merge --help`, `glab mr approve --help` and `gh pr merge --help` (or `-h`) are read-only and labeled as help. Actual merges and GitLab approvals still require the full reviewed head SHA.
- **Submitting onto a newer branch**: If selected text changes conflict with the target, choose **Let Picket resolve and continue** or pause for manual review. For a single pair of distinct insertions you can also choose the order directly. One approval covers only the listed conflicts in that group. The Agent can ask about ambiguous intent. Picket preserves clean lines, rechecks the inputs, then transfers the whole group to an isolated branch. The original draft stays untouched; partially staged files contribute only staged changes. If interrupted, send a follow-up to recheck progress. Conflict permissions do not carry over.
- **Long submissions and retries**: Custom Actions start with 10 minutes of model wait time. Each distinct saved isolated commit and the combined cleanup milestone add 5 minutes, up to 30 minutes total. Host tools and user decisions pause the clock; the 2-minute idle timeout still applies. Near the limit Picket saves progress at the next tool boundary and asks the Agent to wrap up. Repeated reads and checkpoint claims do not extend the budget.
- **Resuming after a review fix**: Picket keeps the original and subsequent commit snapshots separately from permission to commit. For an interrupted two-stage submission with recorded requests covering the original selection, returning with extra drafts can resume promotion and cleanup without submitting those drafts. Picket checks the checkout, review history, remote commits and current files again. If cleanup is blocked it preserves the recovery worktrees and offers **Continue Cleanup** or **Keep Files and Branches** when eligible, rather than reporting full success.
- **Cleanup after a two-stage merge**: For `submit to <first> then <final>`, Picket checks the submitted commits against both live remote branches before cleaning local duplicates. If some drafts must stay, the result names the verified destination and explains why local sync was skipped. The Agent decides how to finish local cleanup and sees each result before it finishes. It can inspect Git, request a verified fast-forward of the original branch, remove a Picket worktree and safely delete the matching development branch. A removed worktree is not proof of branch deletion. The host checks the checkout, drafts and commit IDs before writes; it does not start a fast-forward or delete a branch after the Agent exits. **Continue Cleanup** rechecks pending local work without repeating completed remote deletions.
- **Temporary test outputs**: In a verified submission worktree, Git-ignored `target/` contents and `.flattened-pom.xml` beside a tracked `pom.xml` can be discarded. For other ignored files such as test logs, Picket compares the checkout before and after a project command targeting it by an explicit absolute path. It backs up new, unchanged regular files under `~/.picket/worktree-backups/` and verifies the copies before removal, even when tests failed. The timeline shows the backup location. Limits per worktree: 128 files, 8 MiB each, 32 MiB total. Unverified files (including logs from older sessions), later edits, sensitive paths, Local Keep, links and backup failures block removal. Picket lists examples to review before retrying.
- **Baseline checks**: The Agent can create a separate detached checkout at a fresh system temporary path with `git worktree add --detach`, inspect it and request non-force removal within the same action, independently of submission cleanup. Picket rechecks ownership, revision and file state. It does not adopt existing directories or remove verification checkouts after the Agent exits.
- **Review fixes in an existing submit worktree**: After you approve a fix, Picket can reuse the isolated worktree for the reviewed branch and commit. Only files selected for this transfer are eligible; partially staged files contribute only staged content. Picket leaves conflicting drafts in place and stops if the worktree or reviewed revision has changed.
- **Skill sync**: Updates keep your enabled skills together. If one fails validation, the previous version stays active. Incompatible inactive skills are marked **Unavailable**; hover or focus a row to see why. Ordinary links must stay inside the skill. Explicit `{{REPO_ROOT}}/rules/` Markdown references and their linked rule documents are copied from the same Git revision. Links from rules to `generated/<name>/SKILL.md` resolve only to enabled skills, never to your machine's generated files.
- **Autonomous Custom Actions**: Starting an action lets the Agent run permitted commands and writes without per-command prompts, including push and verified cleanup when requested. This replaces the former approval setting for all users. Decisions, conflict resolution, CLI installation and replacing an existing ignored output still require your input. Local Keep, unselected drafts and destructive Git operations remain protected.
- **Project tools and recovery**: Actions can inspect reflogs and stage exact transferred paths in a new isolated worktree. `git commit -m` there uses the same verified group commit as the submission tool. Cleanup can recover missing worktree paths and snapshots from matching prior runs, not permission to commit. Ambiguous history or changed inputs stop cleanup or retain the affected drafts. Project scripts use your login shell `PATH`; text pipelines run in isolation offline.

<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/screenshots/en/workbench-light.png" alt="Picket Light Theme with Directory Tree View and Custom Action Split Button switcher" width="360" /><br />
      <sub><strong>Light Theme &amp; Custom Actions</strong> · Directory tree view &amp; Split Button switcher</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/screenshots/en/workbench-run.png" alt="Picket Local Run Services tab showing Running Now pin bar, Spring Boot and Vite services, port chips, collapsible groups, Shared Env, and command discovery" width="360" /><br />
      <sub><strong>Local Run Services</strong> · Running Now pin bar, clickable ports, groups &amp; command discovery</sub>
    </td>
  </tr>
</table>

### 3. Local Run Services & Run Logs

- **Model-free service management**: Start, stop, and restart development servers, APIs, and scripts from the **Run** tab without configuring a model, with clickable local ports, usage-based command ranking, and collapsible groups.
- **Project command discovery**: Scan single- and multi-module projects (npm/pnpm workspaces, Maven, Gradle, Cargo, Go) to discover runnable commands, or add and group them manually.
- **Spring Boot profiles**: Expand a Maven or Gradle service to select one or more profiles found in its `application-*` and `bootstrap-*` resource filenames. Each selection adds a separate command. **Project default** leaves the profile to Spring and your environment. A configuration file does not guarantee that its services are reachable.
- **Saved scan results**: Reopening the scanner shows the last successful scan for this worktree, even after restarting Picket. Use **Scan Again** to refresh it after project changes. Cancelled or failed scans keep the previous results. Scanning never changes saved commands.
- **Shell environment & process cleanup**: Services inherit your login shell environment with shared repository variables and per-command overrides. Stopping a service or quitting Picket cleans up its entire process group.
- **Independent Run Logs window**: View multi-service live logs alongside **Git Log** tabs, filter output with **⌘F**, scroll up without losing your place, and close tabs without stopping running services.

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

### 4. Compact Mode & Native macOS Experience

- **Pinned Compact Mode**: Collapse the workbench into a floating two-row bar pinned above other windows, with quick drawers to switch branches, toggle files, pick actions, or control services.
- **Menu bar residency**: Closing the main window leaves active tasks and local services running. Check multi-repository status, open logs, or stop services directly from the macOS menu bar.
- **Motion & accessibility**: The highlight stretches and springs into place when you switch between **Git** and **Run**, change settings or action modes, or switch log tabs. Content switches immediately. Turn on **Reduce Motion** in macOS to skip the animation.
- **Native appearance & signed updates**: Supports English and Simplified Chinese, System / Dark / Light themes, native **Liquid Glass** on macOS 26+ (respecting Reduce Transparency and Increase Contrast), and signed in-app updates under **Settings → General → Version**.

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

1. **Open, create, or clone a repository**: Open an existing folder (initializing Git if needed), create a new local repository, or clone from an HTTPS/SSH URL using your local Git credentials. Connect a remote anytime via **Connect Remote…**.
2. **Configure a model (for AI features)**: Add a provider connection in **Settings → Models** to use **C-Push** and AI-assisted actions. Local Run Services and standard Git operations work without a model.
3. **Select your scope**: Check the files you want to ship, move local-only edits into **Local Keep**, or double-click a file to view its diff in your IDE.
4. **Ship or run**: Click **C-Push** (with optional one-off instructions), run a **Custom Action**, or switch to **Run** for local services. If a push, rebase, or submission is interrupted, Picket verifies live Git history before resuming so you can retry safely without duplicating commits.

---

## Supported Providers & External IDEs

### Model Providers

Configure each provider connection once (base URL &amp; API key), then fetch remote models or add child models on demand. Set the **Default Thinking Level** (`Off` / `Low` / `Medium` / `High`, initially `Off`) in each model’s advanced settings. Picket falls back to `Off` if the provider rejects reasoning parameters.

**Temperature** is optional in each model’s advanced settings. Leave it blank to let the provider choose, or enter a value from `0` to `2` supported by the model. Connection tests and tasks use the same setting. Some models require `1`, and some APIs omit temperature when thinking is enabled.

**C-Push** uses the selected model’s default thinking level. New and existing **Custom Actions** follow it too, unless you choose a different level in the action editor. An explicit `Off` overrides an enabled default. The choice syncs with the action across repositories and never changes the model’s settings. Choose `Model default` to follow the selected model again.

| Provider | Default API Format | Notes |
| --- | --- | --- |
| **Anthropic** | Anthropic Messages (`/v1/messages`) | |
| **OpenAI** | OpenAI Responses (`/responses`) | Also supports Chat Completions |
| **DeepSeek** | OpenAI Chat Completions (`/chat/completions`) | |
| **Ollama (Local)** | OpenAI Chat Completions (`/chat/completions`) | Local endpoint (e.g. `http://127.0.0.1:11434/v1`), no API key required |
| **Custom Compatible** | Configurable | Supports OpenAI Chat Completions, OpenAI Responses, and Anthropic Messages |

For [Kimi Code](https://www.kimi.com/code/docs/en/kimi-code/models.html), choose **Custom Compatible** and use the model ID from your plan. Picket presets a 1M context window and 128K output for `k3.2-flash`, `k3.1-pro`, `k3.1-pro-highspeed`, `k3`, and `kimi-for-coding`. For `k3-256k` and `kimi-for-coding-highspeed`, the defaults are 256K and 32K. If your plan limits `k3` or `k3.1-pro` to 256K, set the context window to `262144` in advanced settings.

### External IDEs

Open file diffs and jump to code from review findings in your preferred editor. Picket auto-detects installed editors and lets you set a per-repository preference for **IntelliJ IDEA**, **RustRover**, **WebStorm**, **Visual Studio Code**, and **Cursor**. For JetBrains file and line jumps, Picket passes the existing project directory before the file so the IDE does not mistake the filename for the project name.

---

## Security & Privacy

- **Local storage**: Settings live in `~/.picket/`, with API keys stored separately in `~/.picket/credentials.json`.
- **Manual cleanup**: In **Settings → General → Cache & history**, review the count and estimated size of idle temporary folders and completed task history across all repositories. Selecting categories shows the estimated total. Only eligible records count toward the history estimate. Confirming history deletion permanently removes those messages and follow-up context, not Git commits. Picket skips active or recoverable tasks and only removes marked, unlocked folders left by IDE diffs, isolated shell commands and CLI requests. Older unmarked folders, settings, credentials and repository files are left alone. Settings scrolls to reveal the cleanup list, results and manual update checks when needed. Background checks leave your scroll position alone.
- **Protected key reveal**: Viewing a saved key requires Touch ID or your macOS login password, and automatically hides after 30 seconds or when the window loses focus.
- **Isolated credentials**: Picket starts with no repositories or models configured. Git and platform actions reuse your existing local sign-ins.
- **Controlled execution**: The native Rust layer validates Git writes, file edits, and local commands before execution.

---

## Installation & Building from Source

> **System Requirements**: **macOS 14.0+ on Apple Silicon (`arm64`)**.

### Option 1: Download Prebuilt Release

Download the `.dmg` from [GitHub Releases](https://github.com/dpbs-715/Picket/releases) and drag Picket into Applications. The ad-hoc signed test build requires one Terminal command before first launch:

```bash
xattr -dr com.apple.quarantine /Applications/Picket.app
```

### Option 2: Run or Build from Source

Prerequisites:
- Xcode Command Line Tools (`xcode-select --install`)
- [Node.js](https://nodejs.org/) `24.17.0` and [pnpm](https://pnpm.io/) `10.28.1`
- [Rust](https://rustup.rs/) `1.100.0` via `rustup` (pinned in [rust-toolchain.toml](rust-toolchain.toml))

```bash
git clone https://github.com/dpbs-715/Picket.git
cd Picket
pnpm install --frozen-lockfile
pnpm desktop dev
```

Run `pnpm desktop build` to produce `src-tauri/target/release/bundle/macos/Picket.app`.

---

## Architecture & Development

Built with **Tauri 2 (Rust)**, **React 19 + TypeScript**, and an isolated **Pi Core** sidecar process, using [shadcn/ui](https://ui.shadcn.com/) Base UI controls adapted to Picket's desktop theme:

- `src/` — React workbench UI, Compact Mode, menu bar Tray Popover, and independent Run Logs / Git Log window.
- `src/ui/` — Shared desktop theme palette, glass recipes (`shared/desktop-canvas.json`), and `shadcn/` Base UI controls.
- `shared/` — IPC and Rust ↔ Pi protocol definitions, generated bindings (`pnpm protocol:sync`), and contract fixtures.
- `agent/` — Bundled Pi Core sidecar runtime, execution profiles, tool loop guards, and built-in Git skills.
- `src-tauri/` — Native Rust desktop coordinator for Git reads/writes, unified Action sessions, local Run process groups, window motion, menu bar tray, isolated credentials, and signed in-app updates.

For maintainer guidelines, architecture boundaries, and CI/release conventions, see [AGENTS.md](AGENTS.md). Never run commands that invoke sidecar preparation concurrently in the same checkout.

Run **Actions → Check → Run workflow** for the web and Rust suites. Pushing a `v*` tag reruns both suites, verifies the browser UI, builds and tests the macOS app, then packages the DMG and creates a draft release.

```bash
pnpm architecture:check                 # TypeScript and Rust dependency boundary checks
pnpm perf:check                         # Selection, scrolling, logs, scan limits, and local Git timings
pnpm protocol:check                     # Verify generated protocol bindings match Rust definitions
pnpm check:web                          # TypeScript, architecture, and Vitest (including sidecar)
pnpm check:rust                         # Rust fmt, Clippy, tests, and protocol check
pnpm check                              # Run both web and Rust check suites sequentially
pnpm ui:verify                          # Headless Chrome UI interaction & layout regression suite
pnpm desktop build                      # Build the release app before package verification
pnpm package:verify --ui                # Native app verification with solid surfaces
pnpm package:verify --ui --liquid-glass # Also verify native Liquid Glass on supported macOS
```

### Local Rust build storage

In a development build, **Settings → General → Cache & history → Review items** also lists the sizes of this checkout’s `src-tauri/target/debug`, `src-tauri/target/release` and `src-tauri/target-smoke` folders when present. These rows are read-only and never count toward cleanup. The scan does not follow symlinks or look in projects you open. File sizes can differ from disk usage reported by `du`.

Development builds keep incremental compilation and limited debug information for Picket. Dependencies omit debug information. Tests retain source locations for backtraces and disable incremental compilation. After a Rust edit, rebuilding the test executable may take longer. Release settings are unchanged.

```bash
pnpm cache:status             # Disk usage under src-tauri, including the separate smoke build
pnpm clean:picket --dry-run   # Preview a cleanup. All three clean commands support --dry-run.
pnpm clean:picket             # Clear Picket's dev/test artifacts, keeping compiled dependencies
pnpm clean:debug              # Clear target/debug, including compiled dependencies
pnpm clean:rust               # Clear target, including release apps and DMGs
```

Cleanup is manual. Stop builds first. These commands only clean this checkout's `src-tauri/target` and leave `target-smoke` and external Cargo directories alone. To track growth, compare `pnpm cache:status` after the first build and again after a few days of normal work. Parent totals include their subdirectories.

## License

Released under the [MIT License](LICENSE).
