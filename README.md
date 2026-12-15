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

- **One-click C-Push**: Analyzes only checked files on demand, groups cohesive changes into Conventional Commits, writes concise commit messages, and pushes — pausing only when a real decision is required. Add quick constraints (e.g. *"commit locally without pushing"*) via the on-demand prompt icon beside **C-Push**.
- **Zero `.git/index` pollution**: Checkboxes control Picket's commit scope without silently running `git add` or `git reset`. Partially staged files commit only their staged hunks by default; unselected staged files and unstaged IDE drafts remain byte-for-byte intact.
- **Submodule versions.** Select an existing submodule's new checkout directly when it has no uncommitted file changes, or select an already staged pointer. Each starts unchecked and is independent of `.gitmodules`. C-Push records only the selected version in the parent, without changing the submodule checkout. **Pull & Rebase** keeps unstaged version changes in place when incoming and replayed commits leave those paths alone. It can replay local version updates, but stops before applying incoming pointer changes or replaying submodule additions, removals, or replacements.
- **Local Keep**: Drag local-only edits (such as `.env.local`) into **Local Keep**, or choose it from the file’s **⋯** or right-click menu. This excludes them from **Select All** and the default commit and review scope across every worktree of the repository. Custom Actions can find and read eligible kept files as marked references, without gaining permission to edit or commit them. Sensitive files are still blocked. Picket does not touch `.gitignore`, `.git/info/exclude`, `skip-worktree`, or `assume-unchanged`. When all changes are in **Local Keep**, you can switch to another commit if the target branch does not touch those paths. Picket preserves the edits without stashing and names the file if it blocks the switch.
- **Repository switcher**: See the destination branch under each repository name. The checkmark on the left identifies the current repository; a dot on the right marks uncommitted file changes outside **Local Keep** on that worktree. In Full and Compact Mode, the scrollbar runs along the switcher’s right edge with room to expand on hover beside the **⋯** buttons. The row’s menu opens toward the lower right when there’s enough room. Right-click the row or use **⋯** to open the displayed worktree in Finder, copy its path, or remove the repository from Picket. Opening the actions does not switch repositories. Removal takes effect without a second confirmation and keeps local files, worktrees, and project settings. The footer confirms removal immediately, even when it leaves no repositories open. Reopening the repository clears the old receipt. Finish that repository’s pending Git tasks in Picket and stop its running services before removing it.
- **Frequently used repositories and branches**: In Full and Compact Mode, the switchers show more-used entries first. Ties favor the most recently used entry, and unused entries keep their original order. Opening or switching repositories and switching branches in Picket builds this history on your Mac across restarts. Refreshes and failed switches do not count.
- **Branch picker**: Search local and remote branch names, or worktree names, branches, and paths. Search only filters local records. The search field, **Fetch Updates**, **New Branch**, and **New Worktree** stay above the scrolling list in Full and Compact Mode. Opening with the keyboard focuses search. Use **Tab** to move through the controls; **Esc** clears a focused search before closing the picker.
- **Local branches and worktrees**: Click a local or remote branch to open its actions, then choose **Checkout** or **Go to** its existing worktree. From a remote tracking branch, create a local branch or a worktree, or merge it into the current branch using the commit on record. These actions do not fetch, push, or change the tracking setup. **Fetch Updates** beside the search field refreshes the selected remote’s local tracking branches without merging, changing files, switching branches, fetching tags, or pruning. Use the **Message Dock** to choose a remote if there is more than one, and review the source or remote before confirming. In narrow windows and Compact Mode, the actions stay in the same picker without resizing it; going back preserves the list position. The creation shortcuts open their forms in the **Message Dock**. A new worktree starts from the current branch by default. Choose whether to create a branch, name the folder, and pick a parent folder; the Dock shows the final path before **Create & Open Worktree**. Worktree rows show the directory, branch, and change state separately. Right-click a worktree or use **⋯** → **Remove Worktree** to confirm the exact directory in the Dock or see why it cannot be removed. Removing a clean linked worktree deletes its directory but keeps its branch. Picket refuses to remove a worktree with uncommitted content (including ignored files), running services, or unfinished Git operations. Delete a local branch separately only when no worktree uses it and its commits are in the current branch; remote branches are never deleted.
- **Merge locally**: First open the destination branch's worktree, then choose **Merge into** from the source branch's actions. Only committed changes are merged. The destination must be clean, including Local Keep files; Picket does not fetch or push. Confirm the source and destination in the **Message Dock**. If the merge pauses, resolve and stage conflicts in your IDE before choosing **Continue Merge** in the Dock. Reopen it from **View Merge** in the branch picker or the paused merge status in Compact Mode. The sheet lists unmerged files so you can open them in your IDE. Picket only offers in-app abort while the paused merge is still untouched. After restarting Picket, finish or abort an unfinished merge in your IDE or terminal.
- **Git Log**: In the full Git view, use the Git Log icon beside Refresh to open history alongside service logs. Start on the current branch or choose a local or remote-tracking branch. Follow the commit graph, search within that branch by commit message or hash, and inspect the changed files. **Home** and **End** move to the first and last loaded commits. In the narrow details view, press **Esc** to return to the list. Open a file's historical diff in your configured IDE without changing branches or the working tree. When switching branches or commits, the old content fades out and the new content fades in without moving the panes.
- **Clean workspace navigation & recovery**: Switch between **List View** (equal-height rows showing the folder or repository root) and **Directory Tree View** (with tri-state folder selection), manage local/remote branches and linked worktrees from an IDEA-style menu with live external sync (local branch icons align with remote folders; remote groups follow slash-separated prefixes, keep folders first in name order, and rank branches within each folder by usage), run lossless **Pull & Rebase**, **Retry Push** without re-committing, and resolve conflicts via explicitly authorized Agent merge or external IDE handoff. **Sync Status** distinguishes uncommitted file changes from commits waiting to be pushed, and labels counts based only on local records. The full Git view centers **No uncommitted changes** with a checkmark when the working tree is clean, or **No changes outside Local Keep** with a shield when only kept files remain. Local Keep stays below the message, pending pushes are shown separately, and Git Log and Refresh stay on the right.

### 2. Unified Action Engine, Custom Actions & Git Skills

- **Interactive Message Sheet.** Follow **C-Push**, **Custom Actions**, and **Pull & Rebase** in one place. The progress bar counts verified local commits against the C-Push plan; steps without a known total show the current status instead. After a failed push, **View Push Failure** opens the sheet; **Retry Push** there sends the existing commits without creating new ones. Open review findings in your IDE, open Issue and PR/MR links shown below action results in your default browser, or ask follow-up questions in the sheet. For GitLab project links with a short internal hostname, Picket uses the HTTP(S) address from a matching Git remote when it identifies a single destination, preserving query parameters and comment anchors.
- **Custom Actions across repositories.** Switch actions from the footer in Full or Compact Mode, even on a clean working tree. Write actions yourself or draft them with Picket, then choose which repositories to sync. When drafting, **Enter** in a custom reply goes to an unanswered question or submits all answers together. **Esc** stops generation before closing the editor. A new `submit` does not reuse a completed run's cleanup record or carry one over from another branch.
- **Settings and confirmations.** Custom provider examples are hints, not saved defaults. In **Settings → Skills**, edit a source and sync it directly, or press **Esc** to cancel the edit. Picket asks for confirmation before restoring built-in skills, deleting a model, or deleting a Custom Action.
- **Action Approval.** Choose **Ask**, **Auto**, or **Always Allow** in **Settings → General**. In Auto mode, routine steps can proceed and high-risk commands require confirmation. Approval cards show what will run and where before you choose. Picket blocks force-pushes and destructive resets.
- **Find and edit project files.** Search by name or text with bundled ripgrep. Filters can match alternatives (`**/*{test,spec}*.ts`) or exclude a folder (`!legacy/**`). Custom Actions can find non-ignored files that are not selected or tracked yet. Picket searches files it has already opened safely, skips sensitive files, marks legacy-encoded matches whose text cannot be shown exactly, and says when it could not show every match. Long file reads give the line number to continue from. A Custom Action can make several exact edits to one file at once, keeping its line endings. Editing or replacing an existing Git-ignored report uses the same approval rule: in **Auto**, a separate model request with no tools checks whether the user authorized that overwrite; if the request is unclear or the review is unavailable, Picket asks. **Ask** and **Always Allow** still require explicit approval for overwriting these outputs. Picket keeps the report out of the action’s commit and stops if the branch, HEAD, or file changes while approval is pending. These operations do not change the C-Push selection.
- **Project tools.** Custom Actions use your login shell's command search path (`PATH`) for ordinary checks and scripts. They do not import other shell variables or automatically install missing project tools. For text pipelines, a Custom Action can use an isolated, offline shell. **Ask** prompts before each run; **Auto** and **Always Allow** use the same sandbox without a prompt. The shell reads only copies of explicitly named project text files, writes only to disposable scratch space, and cannot use Git, platform CLIs, or project toolchains. Use normal project commands for builds and tests. If the shell cannot be isolated, Picket does not run it. The shell reports whether stdout or stderr was truncated. The session timeline names missing commands and unsupported flags and records exit codes without saving raw command output.
- **After a submission merges back.** When several MRs split a tracked, unstaged file, Picket checks that every submitted commit reached the same original branch and that the merged file exactly matches the original draft. It backs up and clears the duplicate once. If it cannot verify a path, it keeps it and reports why. After approved full cleanup, Picket updates the original branch from its matching upstream only by fast-forward, with a clean checkout or just non-overlapping Local Keep edits. It skips the update on divergence, other drafts, or an unsafe checkout. It never stashes, rebases, or pushes as part of this update.
- **Git and platform tools.** Picket reuses your local `gh` and `glab` sign-ins. GitLab actions share the authentication check for the remote host and port, use supported `glab` arguments for Issue and MR lookups, and preserve multiline Issue and MR comments. When you resume an interrupted GitLab submission, Picket checks the current state of the recorded MRs before asking the model to continue. If an MR cannot be verified against the repository and recorded revision, the action stops without replaying writes. Picket runs `submit` in an isolated worktree using the files selected for that action. When a submission merges back into the original branch, Picket can back up and clear recorded formatting edits that match both the submitted commit and the live merge target. Later drafts that were not submitted are left intact. If an action times out after both merge stages and Issue closure have been recorded, choose **Continue Cleanup** to recheck the merge and finish the remaining cleanup without a model. The Message Sheet distinguishes model timeouts from the task's cumulative wait limit and records tool rejection reasons. The built-in `create-issues` and `submit` workflows default to short English descriptions for new Issue branch names (for example, `42-fix-login-timeout`), regardless of commit language. Manage the eight built-in Git skills in **Settings → Skills**. Synced copies take precedence over the built-in versions.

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

### 3. Local Run Services & Independent Run Logs

- **Git and Run views.** Start and stop development servers, APIs, and scripts without a model. The Run view shows the latest log line and clickable local ports. Stop, Restart, and Clear Logs target the instance shown in the window or menu bar. A delayed request cannot stop a replacement service or clear its output. When deleting a command with running services, confirm **Stop & Delete** to stop them before deleting the command.
- **Frequently used commands.** Run commands in Full and Compact Mode are ranked by successful starts and restarts. Ties favor the most recently started command. Groups keep their order and **Running Now** stays pinned where shown. Usage is saved per repository on your Mac across restarts.
- **Scan with Picket.** Discover run commands in single- and multi-module projects such as npm/pnpm workspaces, Maven, Gradle, Cargo, and Go. Without a configured model, the scan dialog offers **Configure Model** or manual entry. Use collapsible groups and filters to find commands. When adding or editing a command, choose an existing group, type a new name, or leave the group blank.
- **Shell environment and cleanup.** Services inherit your login shell environment and support shared variables and per-command overrides. Stopping a service or quitting Picket cleans up its child processes.
- **Run Logs window.** The separate window also hosts Git Log tabs. Service tabs put names first, with command details, local URLs, and Clear and Stop controls in the selected tab. Press **⌘F** to filter the current service’s logs and see the match count. At the minimum window size, the toolbar uses less space and long URLs scroll horizontally, leaving room for output. Repeated blank progress updates collapse so they do not crowd out useful output. Each process keeps up to 2,000 recent lines within a 512 KiB buffer. Only the visible service tab streams log lines. Reopening it loads the retained output. When finished services exceed a shared 32 MiB log budget, Picket releases the oldest finished logs first, keeping exit status and the last preview. Scroll up to read earlier output without following new lines, then use **Jump to latest** in the footer to resume. Closing a log tab keeps the service running.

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

- **Native window controls.** The macOS close, minimize, and full-screen buttons line up with the repository selector and toolbar in both Full and Compact Mode. The buttons stay aligned while you drag the main window wider or narrower.
- **Compact Mode.** Double-click the blank top bar or use the toolbar toggle to switch to the two-row view. Drag the top bar to move the window; its edges and corners cannot be dragged to resize it in Compact Mode. Pin it above other windows and use its drawers to switch branches, select files, or control services.
- **Operation feedback**: In Full Mode, short receipts, warnings, and errors are centered between the model picker and the action controls, without moving the Message Sheet. Open a warning or error for details. When applicable, **Model Settings** stays one click away. Git status read problems are shown in the Git view without a duplicate footer notice. If the folder has no Git repository, choose it again to initialize it; for other errors, retry or open **Technical Details**. Compact Mode keeps its one-line feedback beside Run and C-Push, with details available on demand. Hovering **Progress** adds a subtle tint without changing the text color in either mode.
- **Menu bar controls.** Closing the main window leaves active tasks and local services running. Each repository row shows the branch and working tree or task status beneath the name. Commits to push or pull appear separately on the right, based on local records. The menu bar also lets you open logs or stop services.
- **Appearance and updates.** Switch between English and Simplified Chinese and choose System, Dark, or Light appearance. On macOS 26 or later with native Liquid Glass support, **Liquid Glass** is on by default unless you already have a saved preference. Change it in **Settings → General**. In Full and Compact Mode, the workbench uses clear glass and soft blur with a subtle top-to-bottom fade that keeps text and footer controls readable. Local Keep sits on the same glass, and the action instructions use a small pill instead of a separate band. Settings, model configuration, Custom Actions, and Run command pages share the glass background. Repository, model, and action pickers use a translucent frost with a soft rim, shared with Compact Mode drawers. Picker rows leave a small gap between selected and hovered backgrounds. The shared progress, question, and result sheet floats just above the footer as one rounded, frosted surface. Inputs and destructive confirmations stay solid. The Run Logs and Git Log window follows the same switch, with a stronger tint behind the text. Reduce Transparency and Increase Contrast restore a solid canvas. Picket remembers your choice alongside the theme. Macs without Liquid Glass support keep the solid appearance. Find signed app updates under **Settings → General → Version**. During a download, Picket shows a progress bar and percentage when the package size is known. If the total is unknown, it shows only how much has been downloaded so far.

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

1. Choose **Open Local Repository…** and select a folder, or clone a remote repository from the empty workbench. If it isn't a Git repository yet, choose **Initialize and Open**, or cancel to leave it untouched. You can also choose **New Local Repository…** in the repository switcher or empty workbench and use **New Folder** in the macOS picker. Initialization does not edit, stage, or commit your files. Add a model in **Settings → Models** to use C-Push.
2. Select the changes you want to send. Put local-only edits in **Local Keep**, or double-click a file to view its diff in your IDE.
3. Click **C-Push**, or pick a **Custom Action**. Use the prompt icon to add instructions for this run.

To download a repository, select **Clone Remote Repository…** in the repository switcher. Paste an HTTPS or SSH Git address, choose a save location, and select **Clone & Open** in the Message Sheet. Picket uses your local Git credentials; the target folder must not already exist. The progress can be reopened from the switcher. Collapsing the sheet does not cancel the clone. If Picket cannot open an already downloaded repository, **Retry Open** uses the saved files without downloading again.

Creating a local repository does not create a remote. If the repository has no remote, select **Connect Remote…** and paste an existing repository's HTTPS or SSH address. **Connect** saves the address without uploading commits. If it saves successfully but Git status cannot be read, use **Refresh Remote Status** rather than connecting again. Closing the sheet or switching worktrees keeps the form's draft and any error for that worktree while Picket is open.

If C-Push reaches the push step without a remote, the same sheet offers **Connect & Push** for the shown branch. If another Git client already connected a remote, use its existing address to **Confirm & Push**. Picket does not replace the remote. It pushes the approved commit as the branch tip at the confirmed address and runs your Git `pre-push` hook with the configured remote name and branch ref. When retrying, Picket checks if the remote branch already includes that commit, even if the branch has moved forward. It does not repeat local commits or uncheck new edits. If the address changed or is missing, Picket asks again.

Reopening the same Git checkout keeps its pending task. If you initialize a different repository in the same folder, Picket keeps your prompt draft but does not carry over the old task or approval. Retrying a task after restarting Picket leaves your saved prompt alone.

At startup, Picket opens the last active repository and checks any repositories needed for task recovery first. It restores the other repositories in the background without switching your view or replacing a draft you are editing. If you open one of them yourself before it finishes loading, files you previously unchecked stay unchecked.

Reloading the workbench reconnects to running tasks without restarting them. A late save from the previous window cannot overwrite the new window's drafts. After an interrupted C-Push, Picket checks the commit record against Git before counting another group as complete. If the branch moved and the commit cannot be verified, check Git history before starting again. If a recovery record cannot be saved, Picket reports it; completed operations are not rolled back.

---

## Supported Providers & External IDEs

### Model Providers

Configure each provider connection once (base URL &amp; API key), then fetch remote models or add child models on demand. The Add Model form opens with focus on Model ID. Before deleting a connection, Picket shows how many child models will be removed and whether they include the active model.

| Provider | Default API Format | Notes |
| --- | --- | --- |
| **Anthropic** | Anthropic Messages (`/v1/messages`) | |
| **OpenAI** | OpenAI Responses (`/responses`) | Also supports Chat Completions |
| **DeepSeek** | OpenAI Chat Completions (`/chat/completions`) | |
| **Ollama (Local)** | OpenAI Chat Completions (`/chat/completions`) | Local endpoint (e.g. `http://127.0.0.1:11434/v1`), no API key required |
| **Custom Compatible** | Configurable | Supports OpenAI Chat Completions, OpenAI Responses, and Anthropic Messages |

### External IDEs

You can open diffs and jump to code from review findings in an external IDE. Picket detects installed editors and lets you choose a preferred one for each repository. Supported editors include **IntelliJ IDEA**, **RustRover**, **WebStorm**, **Visual Studio Code**, and **Cursor**.

---

## Security & Privacy

- **Local storage.** Picket keeps its settings in `~/.picket/` and stores API keys separately in `~/.picket/credentials.json`.
- **Key reveal.** Viewing a saved key requires Touch ID or your macOS login password. Picket hides it after 30 seconds or when the window loses focus.
- **Separate model credentials.** Picket starts with no repositories or models and asks you to configure model connections. Git and platform operations use your existing local sign-ins.
- **Controlled execution.** The native Rust layer validates Git writes, file edits, and local commands.

---

## Installation & Building from Source

> **System Requirements**: **macOS 14.0+ on Apple Silicon (`arm64`)**.

### Option 1: Download Prebuilt Release

Download the `.dmg` from [GitHub Releases](https://github.com/dpbs-715/Picket/releases) and drag Picket into Applications. The ad-hoc signed test build needs one Terminal command before first launch.

```bash
xattr -dr com.apple.quarantine /Applications/Picket.app
```

### Option 2: Run or Build from Source

Install these tools first.
- Xcode Command Line Tools (`xcode-select --install`)
- [Node.js](https://nodejs.org/) `24.17.0` and [pnpm](https://pnpm.io/) `10.28.1`
- [Rust](https://rustup.rs/) `1.100.0` via `rustup` (pinned in [rust-toolchain.toml](rust-toolchain.toml))

```bash
git clone https://github.com/dpbs-715/Picket.git
cd Picket
pnpm install --frozen-lockfile
pnpm desktop dev
```

Run `pnpm desktop build` to create `src-tauri/target/release/bundle/macos/Picket.app`.

---

## Architecture & Development

Built with **Tauri 2 (Rust)**, **React 19 + TypeScript**, and an isolated **Pi Core** sidecar process. Shared React controls use [shadcn/ui](https://ui.shadcn.com/) with Picket's desktop theme:

- `src/` — React workbench UI, Compact Mode, menu bar Tray Popover and independent Run Logs window. `src/features/workbench/services.ts` defines the feature interfaces; `src/desktop/workbench.ts` wires their native IPC adapters.
- `src/ui/theme/` — Shared desktop palette and glass recipes. The WebView and native window read the same canvas colors and tray radius from `shared/desktop-canvas.json`. Native appearance changes go through `src-tauri/src/window_motion/appearance.rs`; the tray and tools window read the resulting state.
- `src/ui/shadcn/` — Shared controls adapted from shadcn/ui's Base UI components, including form pickers, tabs, menus, dialogs, progress bars, and empty states. The Run list, scan results, Run Logs, and Git Log use the same search control. Its clear button returns focus to the input. Text fields and form pickers share the same focus border and halo as the extra instructions box. Action hints appear on hover or keyboard focus. Single-choice questions, provider selection, and Run icon selection support arrow keys.
- `shared/` — Desktop IPC and Rust ↔ Pi commands, events, tool names and per-task tool lists. Change the Rust definitions first, run `pnpm protocol:sync` and review `shared/generated/` alongside the examples in `shared/fixtures/`. Pi builds its model tools from that list. Rust still checks each call, its arguments and the approved scope.
- `agent/` — Bundled Pi Core sidecar runtime, execution profiles, tool loop guards, and built-in Git skills.
- `src-tauri/` — Native Rust desktop coordinator for Git reads/writes, unified Action sessions, local Run process groups, window motion, menu bar tray, isolated credentials, and signed in-app updates. `src-tauri/src/workbench/` owns startup, reconnection and saved workbench preferences; `repository/` owns Git reads and the validated checkout registry.

Startup recovery and menu bar refresh share a three-repository background scan limit. The tray reads summaries derived from the validated checkout registry, not full file lists. Normal reads stream the Git index; writes still require fresh checks against the complete index and can be refused if it exceeds the safety limit. The workbench uses a fixed-size scope digest for stale UI detection, not for write authorization. Run and Action modules publish domain state; desktop adapters own window events and tray presentation.

For development guidance, see [AGENTS.md](AGENTS.md). `pnpm check` includes the architecture tests in Vitest and Rust. They check imports across the WebView, shared protocols and sidecar, keep workbench state independent of UI and native adapters, and prevent the Git repository layer from depending on workbench or action orchestration.

`pnpm protocol:check` and `pnpm protocol:sync` check Serde attributes on exported types before generation. Review new attributes in `src-tauri/src/protocol_export/serde_compat.rs` and test their wire behavior. `pnpm ui:verify` reports the initial JavaScript bytes per window, including shared imports, and checks chunk sizes and window dependencies.

Pull requests and pushes to `main` run three macOS arm64 jobs in parallel, each in its own checkout. One runs TypeScript, Vitest and Chrome. Another runs Rust tests, Clippy and protocol checks. The third builds the app and verifies the native package. The combined check requires all three. Never run sidecar preparation concurrently in one checkout. Production and smoke builds use separate target directories. Only pushes to `main` populate the Rust dependency caches and upload the verified production app for one day.

Pushing `main` and a `v*` tag together starts two workflows. After verifying versions, the tag workflow waits for the same repository's `main` checks on the exact tagged commit. A successful run lets it reuse the checks and the verified app from that attempt. If the app is unavailable, the release job rebuilds and verifies it. Manual runs and tags without a confirmed successful run perform all checks and builds independently. The release workflow still verifies the DMG, signs the update when a key is configured and creates a draft release for version tags.

```bash
pnpm architecture:check     # Run just the TypeScript and Rust dependency checks
pnpm perf:check             # Selection, scrolling, logs, scan limits and local Git timings (44,000 temporary files)
pnpm protocol:check         # Compare Rust output with the generated bindings without updating them
pnpm check:web              # TypeScript, architecture and Vitest (including the macOS sidecar)
pnpm check:rust             # Rust fmt, both Clippy configurations, tests and protocol comparison
pnpm check                  # Both check groups, sequentially in one checkout
pnpm ui:verify              # Headless Chrome UI interaction & layout regression suite
pnpm desktop build          # Build the release app before package verification
pnpm package:verify --ui                # Native app verification with solid surfaces
pnpm package:verify --ui --liquid-glass # Also exercise native Liquid Glass on supported macOS
```

## License

Released under the [MIT License](LICENSE).
