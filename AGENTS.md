# Picket Maintainer Guide

These instructions apply to coding assistants working in this repository, not to Picket's in-app Agent. Follow any nested `AGENTS.md` within its subtree.

## Working in This Repository

- Check `git status` first and preserve existing work. Commits, pushes, resets, cleans, and branch operations require explicit user authorization. An in-app C-Push or Custom Action authorization does not grant permission to mutate this checkout or its history.
- Start with [README.md](README.md) and the affected code and tests. Consult local `docs/development.md` and `docs/ui-spec.md` for design decisions when available; newer decisions and the current implementation take precedence. `docs/development-plan.md` and `docs/validation/` are historical, not acceptance gates. Ask if a necessary requirement is missing or conflicts with newer evidence. Keep `docs/` untracked and do not ship `docs/design/`.
- Reply in the user's current language. Keep repository files in English except local `docs/`, `README.zh-CN.md`, and runtime translations in `src/i18n/`, `agent/src/i18n.ts`, and `src-tauri/src/i18n/`. Update both READMEs and the relevant tests when changing user-facing behavior. Get confirmation before changing established UI behavior outside the request, permission boundaries, or supported platforms.

## Code Ownership

Keep changes and tests with the owning feature. Reuse existing boundaries; keep shell execution and authorization out of the WebView. For IPC changes, update the Rust types, TypeScript decoders, and contract tests. Regenerate `shared/generated/` with `pnpm protocol:sync`; do not hand-edit generated files, dependencies, caches, or build artifacts.

## Agent-Led Custom Actions

- First ask what concrete harm a restriction prevents. Remove needless barriers rather than adding a tool for each exception. Custom Actions run permitted in-scope writes directly, without a configurable approval mode. Keep genuine decisions and protected operations explicit; never infer authority from a historical cleanup receipt.
- Before adding a scenario-specific branch, check whether the Agent received the relevant facts, has general tools to act on them, and can request the necessary user decision or authorization. Prefer fixing the missing capability or guidance over encoding a strategy for each Git error, file type, or business rule.
- Let the Agent choose a strategy, explain trade-offs, ask about genuine ambiguity, and verify the outcome. Keep authorization, exact scope, validated writes, cancellation, and recovery evidence in Rust. Model output, skill text, and ordinary chat replies are not permission grants.
- A failed tool is not necessarily a failed task. Return actionable, redacted facts and distinguish no change, confirmed effects, and uncertain results. Stop unsafe retries without losing the original blocker or verified progress. Reconcile against live state before continuing; never silently drop files or duplicate completed work.
- Test capabilities with distinct scenarios using the same tools, including refusal, stale input, and interrupted execution. Keep deterministic safety checks even when the Agent can propose a plausible result.

## Git and Action Safety

- Git is the source of truth. Route writes through Rust's validated, repository-scoped tools and write coordinator. Neither the WebView nor the model may grant itself permissions or report an unverified commit. Recheck per-file `commitToken`s before committing; `branchToken` is for branch operations and `scopeVersion` detects stale UI scope, not write authorization.
- Checkboxes never change `.git/index`. Construct the exact authorized commit scope, never use `git add -A` as a shortcut. For partially staged files commit only the staged hunks; preserve all unselected staged entries and unstaged drafts byte-for-byte. Ordinary changes start selected; staged submodule pointers start unchecked and are selectable independently of `.gitmodules`. A parent commit must not modify the submodule checkout.
- `Local Keep` paths are shared by worktrees through the canonical Git common directory. They are excluded from Select All and the repository switcher's change dot; scoped C-Push and review exclude them unless explicitly checked. Preserve Custom Action guards for kept paths. Do not change `.git/index`, `.git/info/exclude`, `.gitignore`, or index flags (`skip-worktree`, `assume-unchanged`) to implement Local Keep.
- Run C-Push directly on the selected scope and only pause for a real decision. Guide users without a model to Model Settings, not to a parallel commit path. The extra prompt is guidance, not a literal message or permission to widen scope.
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
- Keep update and restart decisions in Rust. Do not accept arbitrary browser or update URLs from the WebView or commit signing secrets.
- Block installation from a dev build, read-only DMG, AppTranslocation path, or without a configured update verification key. Use `UpdateDrainGuard` to keep installation and restart out of active Git writes, C-Push, or Custom Actions. Run `cleanup_for_restart` before restarting, including cleanup of Pi, Run processes, and temporary IDE diff files.

## Verification

- During iteration, run focused checks. Once related edits are complete, cover the affected areas below together. Documentation and comment-only edits need no build.
  - For styles, run relevant frontend checks and verify the affected layout. For frontend logic or state, run `pnpm check:web`. For UI interactions, also run `pnpm ui:verify`.
  - For a localized Rust change, run `pnpm desktop test <filter>` and confirm the intended tests ran. Run `pnpm check:rust` for module-wide changes or when targeted coverage is unclear.
  - Run `pnpm check` for cross-layer changes, shared contracts, protocol changes, and before release. For packaging, process lifecycle, bundled runtime, or dependency changes, run `pnpm check`, `pnpm desktop build`, and `pnpm package:verify --ui`. Native UI checks need a desktop session. Add `--liquid-glass` for native Liquid Glass changes.
- Use `pnpm cache:status` to investigate build growth. Keep cleanup manual. Only run a destructive `clean:*` command when requested and never as a routine verification step.
- Run from the repository root with `pnpm`. Do not add other lockfiles or change the user's shell profile.
- Run Git tests against disposable repositories and local bare remotes, never against Picket's working checkout or user repositories. Preserve scope, idempotency, cancellation, and child cleanup coverage; do not weaken checks to make a failure pass.
- Keep smoke probes out of release bundles. Do not run commands that invoke `sidecar:prepare` in parallel. Report what passed and what was not run; distinguish browser fixtures, local scripted providers, and live model verification.

## Serena

- Prefer Serena for symbols and references when connected to this checkout; use `rg` and direct reads for ignored files or when disconnected.
- Keep Pi, Codex, and Antigravity server entries separate. Do not add a duplicate root server or commit personal paths or local Serena state.
- After changing Serena configuration, run `serena project index .` and `serena project health-check .` with `~/.cargo/bin` and `~/.local/bin` on `PATH`, then verify TypeScript and Rust symbol/reference lookup. Do not change global client settings to make project indexing work.
