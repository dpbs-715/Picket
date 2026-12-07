# Picket Maintainer Guide

These instructions apply to coding assistants working in this repository, not to Picket's in-app Agent. Follow any nested `AGENTS.md` within its subtree.

## Working in This Repository

- Check `git status` first and preserve existing work. Commits, pushes, resets, cleans, and branch operations require explicit user authorization. An in-app C-Push or Custom Action authorization does not grant permission to mutate this checkout or its history.
- Start with [README.md](README.md) and the code and tests for the affected feature. Picket is maintained for macOS 14+ on Apple Silicon. Use the toolchain versions in `package.json` and `rust-toolchain.toml` and the dependency versions in the lockfiles.
- `docs/` is local and gitignored. Consult `docs/development.md` and `docs/ui-spec.md` for relevant design decisions, but check them against newer user decisions and the current implementation. `docs/development-plan.md` and `docs/validation/` record completed MVP milestones and past verification; they are not a current backlog or acceptance gate. If a necessary requirement is missing or conflicts with newer evidence, ask rather than inventing it. Do not unignore `docs/` or ship the frozen prototype in `docs/design/` as production UI.
- Reply in the user's current language. Keep repository files in English except local `docs/`, `README.zh-CN.md`, and runtime translations in `src/i18n/`, `agent/src/i18n.ts`, and `src-tauri/src/i18n/`. Update both READMEs and the relevant tests when changing user-facing behavior. Get confirmation before changing established UI behavior outside the request, permission boundaries, or supported platforms.

## Code Ownership

| Path | Responsibility |
| --- | --- |
| `src/features/`, `src/ui/`, `src/i18n/` | React workbench, Compact Mode, Settings, Run Logs, menu bar popover, and localization. |
| `src/desktop/` | Typed desktop commands and events. Keep shell execution and authorization out of the WebView. |
| `src-tauri/src/repository/`, `src-tauri/src/actions/`, `src-tauri/src/repo_lock.rs` | Git reads and controlled writes, Action tool policy, session recovery, and write coordination. |
| `src-tauri/src/models/`, `src-tauri/src/pi_runtime/`, `agent/` | Model catalog and credentials, supervision of the bundled Node/Pi Core sidecar, and isolated model tasks. |
| `src-tauri/src/runner/`, `src-tauri/src/tray/`, `src-tauri/src/window_motion/`, `src-tauri/src/updater/` | Local services, native windows, menu bar state, and signed updates. |
| `shared/`, `scripts/` | Cross-runtime contracts and fixtures; development, package, and verification entry points. |

Keep changes and tests with their owning feature. Reuse existing boundaries before adding shared layers. For IPC changes, update the Rust types, regenerate `shared/generated/` with `pnpm protocol:sync`, and keep the TypeScript decoders and Rust/TypeScript contract tests in sync. Never hand-edit generated files, dependencies, caches, or build artifacts.

## Git and Action Safety

- Git is the source of truth. Route writes through Rust's validated, repository-scoped tools and write coordinator. Neither the WebView nor the model may grant itself permissions or report an unverified commit. Recheck per-file `commitToken`s before committing; `branchToken` is for branch operations and `scopeVersion` detects stale UI scope, not write authorization.
- Checkboxes never change `.git/index`. Construct the exact authorized commit scope, never use `git add -A` as a shortcut. For partially staged files commit only the staged hunks; preserve all unselected staged entries and unstaged drafts byte-for-byte. Ordinary changes start selected; staged submodule pointers start unchecked and are selectable independently of `.gitmodules`. A parent commit must not modify the submodule checkout.
- `Local Keep` paths are shared by worktrees through the canonical Git common directory. They are excluded from Select All and the repository switcher's change dot; scoped C-Push and review exclude them unless explicitly checked. Preserve Custom Action guards for kept paths. Do not change `.git/index`, `.git/info/exclude`, `.gitignore`, or index flags (`skip-worktree`, `assume-unchanged`) to implement Local Keep.
- C-Push is the workbench's built-in commit and push flow. Run it directly on the selected scope, guide users without a configured model to Model Settings, and only pause for a real decision. Do not add a parallel manual or no-model commit path. The extra prompt is guidance, not a literal commit message or permission to go beyond the selected scope.
- Keep `main`/`master` protection badges inside branch menus; they do not block commits or pushes on their own. Detached `HEAD` must switch to a local branch before committing. Never auto-force-push, discard user work, or rewrite published history. If a push fails after a commit, preserve the commits and prompt and retry the push only. Reconcile against live Git history before resuming interrupted writes.
- Bind asynchronous Git and Agent operations to the applicable `repositoryId`, `worktreeId`, `sessionId`, `requestId`, and `scopeVersion`. Switching views, cancelling, retrying, or receiving late results must not retarget writes, widen permissions, overwrite newer input, or duplicate commits.
- Preserve Rust's Custom Action policy and approval gates. Only edit conflicted files after the user authorizes resolution for the active conflict. Review findings alone never authorize edits. Do not expose `src-tauri/src/foundation/` diagnostic Git executors to user repositories or bypass their executable-hook checks.

## UI and Runtime Boundaries

- Use [shadcn/ui](https://ui.shadcn.com/) as Picket's React component library. Keep the relevant Base UI registry sources under `src/ui/shadcn/<component>/`, adapted to Picket's theme variables, icons, and desktop sizing. Import from the component directory, keep its styles beside its source, and put styles shared across components in `src/ui/shadcn/shared/`. Use scoped styles; do not apply a global theme or CSS reset. Reuse these components for new controls and migrate existing controls in batches, removing the old implementation once its callers have moved. Keep feature behavior, permissions, and native window chrome with their current owners.
- Preserve focus and input when background results arrive. Do not automatically expand messages over an active editor; the expanded Message Sheet stays in the lower workspace. Use a compact `HelpTip` for necessary clarification instead of permanent explanatory text.
- Keep shared behavior consistent in Full and Compact Mode, and preserve the top-left window anchor when resizing Compact Mode. Tray refreshes come from Rust and must not wake the hidden main WebView. Closing the main or logs window must not stop local Run services.
- Keep the bundled Pi runtime isolated from the developer's Pi login and external host resources. Run services use the user's local shell environment, not the bundled Node, and must not receive model keys. Preserve process-group cleanup on stop, quit, and update restart.

## Local Data, Credentials, and Updates

- Store app data under `~/.picket/` (`0700` directory, atomic `0600` files). Preserve migrations and corrupt-file backups. Persist full model keys only in `credentials.json` by `connectionId`; Ollama is keyless. `models.json` holds public connection metadata (including non-secret `keyHint`s) and child models that reference their connection. Keep the connection's provider and base URL immutable. Settings hydration and child model CRUD must not read the credential file; child model tests and model listing use the connection ID instead of a key.
- Raw keys cross WebView IPC only for explicit provider-form create, update, or test requests, an explicit model-list request for a new connection, or the dedicated `reveal_provider_api_key` reply after macOS `LocalAuthentication`. Never include them in other IPC, ordinary persistence, logs, URLs, errors, crashes, or fixtures. Keep a revealed key in component-local, read-only display state; clear it on hide, after 30 seconds, on window blur, or when the form closes or switches connections. Never send a revealed key back to the runtime.
- Keep a single GitHub Releases update channel (`latest.json`), verified in Rust with `requireSignedVersion: true` and Ed25519 signatures. Do not add `updater:*` or `process:*` capability permissions, accept arbitrary browser/update URLs from the WebView, or commit signing secrets.
- Block installation from a dev build, read-only DMG, AppTranslocation path, or without a configured update verification key. Use `UpdateDrainGuard` to keep installation and restart out of active Git writes, C-Push, or Custom Actions. Run `cleanup_for_restart` before restarting, including cleanup of Pi, Run processes, and temporary IDE diff files.

## Verification

Run from the root with `pnpm`; do not add lockfiles from other package managers.

```bash
pnpm install --frozen-lockfile
pnpm desktop dev          # Native macOS development; pnpm dev is browser preview only
pnpm desktop fmt          # Format Rust
pnpm check                # Protocol sync check, TypeScript, Node, Rust fmt/clippy/tests
pnpm ui:verify            # Isolated headless Chrome UI checks (CHROME_PATH override)
pnpm desktop build        # Build the macOS .app
pnpm package:verify --ui                # Isolated native smoke tests with solid surfaces
pnpm package:verify --ui --liquid-glass # Opt into native Liquid Glass checks on supported macOS
```

- For UI, state, Rust, or protocol changes, run `pnpm check` and the relevant regression tests, including `pnpm ui:verify` for UI interactions. Also build and verify the app for changes to packaging, process lifecycle, bundled runtimes, or dependencies. Native UI verification needs a desktop session. Use `--ui --liquid-glass` when changing the native Liquid Glass appearance. `scripts/desktop.mjs` adds `~/.cargo/bin` to `PATH`; do not change the user's shell profile.
- Run Git tests against disposable repositories and local bare remotes, never against Picket's working checkout or user repositories. Preserve scope, idempotency, cancellation, and child cleanup coverage; do not weaken checks to make a failure pass.
- Keep smoke probes behind `--features smoke-harness` and `VITE_PICKET_SMOKE=1` and out of release bundles. Do not run commands that invoke `sidecar:prepare` in parallel. Report what passed and what was not run; distinguish browser fixtures, local scripted providers, and live model verification.

## Serena

- Prefer Serena for symbol and reference lookup when connected to this checkout; fall back to `rg` and direct file reads. Ignored files such as `docs/` must be read directly.
- Project config is `.serena/project.yml`. Pi (`.pi/mcp-adapter.json`, `agent` context), Codex (`.codex/config.toml`, `codex` context), and Antigravity (`.agents/plugins/picket-serena/`, `antigravity` context) each use their own server. Do not add a duplicate root entry, mix host-specific settings, or hard-code personal paths. Keep caches, logs, memories, and `project.local.yml` local.
- After changing Serena configuration, run `serena project index .` and `serena project health-check .` with `~/.cargo/bin` and `~/.local/bin` on `PATH`, then verify TypeScript and Rust symbol/reference lookup. Do not change global client settings to make project indexing work.
