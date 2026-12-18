import type { RuntimeSkillOverrideCatalog } from '../../shared/pi-protocol';
import {
  BUNDLED_SKILL_FILES,
  BUNDLED_SKILLS_MANIFEST,
  type BundledSkillEntry,
  type BundledSkillsManifest,
} from 'virtual:picket-bundled-skills';

export interface SkillDescriptor {
  name: string;
  description: string;
  source: 'override' | 'bundled';
  files: string[];
}

export type OverrideSkillDocReader = (skill: string, relativePath: string) => Promise<string | null>;

const REPO_ROOT_SKILL_LINK_RE = /\{\{REPO_ROOT\}\}\/skills\/([a-zA-Z0-9._-]+)\/([a-zA-Z0-9._/-]+)/g;
const OPTIONAL_BODY_PARAGRAPH_RE = /(?:Use a body only when[\s\S]*?(?:\r?\n\r?\n|$)|keep single-line by default[\s\S]*?(?:\r?\n\r?\n|$))/gi;

export function stripFrontmatter(markdown: string): string {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '').trim();
}

export function normalizeUpstreamSkillMarkdown(
  markdown: string,
  keepFrontmatter = false,
  activeSkills?: ReadonlyMap<string, SkillDescriptor>,
): string {
  const base = keepFrontmatter ? markdown.trim() : stripFrontmatter(markdown);
  return base.replace(REPO_ROOT_SKILL_LINK_RE, (_match, skillName: string, docPath: string) => {
    if (activeSkills && !activeSkills.get(skillName)?.files.includes(docPath)) {
      return `unavailable skill document: ${skillName}/${docPath}`;
    }
    return `skill://${skillName}/${docPath}`;
  });
}

export function adaptCommitSkillForDesktop(commitMarkdown: string): string {
  return commitMarkdown.replace(
    OPTIONAL_BODY_PARAGRAPH_RE,
    'Always include a blank line followed by 1 to 6 concise `- ` bullet points detailing concrete changes and intent (Picket Desktop two-part commit format).\n\n',
  );
}

export function normalizeRelativeSkillDocPath(rawPath?: string): string {
  const trimmed = (rawPath ?? '').trim().replace(/^\/+/, '');
  const candidate = trimmed || 'SKILL.md';
  if (candidate.includes('\0') || candidate.includes('\\')) {
    throw new Error(`Invalid skill document path: ${candidate}`);
  }
  const segments = candidate.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new Error(`Skill document path must stay inside the skill directory: ${candidate}`);
  }
  return segments.join('/');
}

export const PICKET_DESKTOP_OVERLAY = {
  cpushCommitFormat: [
    'Picket Desktop Commit Overlay (supersedes optional-body and over-splitting interpretations in upstream `commit` skill):',
    '- Always format every `groups[].message` in two parts: `<type>(<optional scope>): <subject>\\n\\n- <detail 1>\\n- <detail 2>` (1 to 6 concise `- ` bullet points detailing concrete changes and intent; never single-line without `- ` bullets).',
    '- Default to cohesive vertical commits (1 commit when changes serve one shared goal); never split a single feature, fix, or refactoring pass horizontally by directory or technical layer (e.g. shared protocol vs agent vs backend vs frontend) or peel off its companion tests, docs, i18n, or lockfiles into separate commits.',
    '- Respect the exact selected scope (`Authorized selected files`); never widen into unselected worktree files or Local Keep files.',
    '- Interactive clarifications and approvals happen through Picket\'s unified dialog rather than terminal prompts.',
  ].join('\n'),
  customActionOverlay: [
    'Picket Desktop Custom Action & Controlled CLI Overlay:',
    '- You have no unrestricted shell. Use only the tools actually supplied. For search and file discovery use `search_repo`; for selected changes use `read_scope_diff`. Marked Local Keep files are read-only references. Do not treat a search or read result as authority to widen review, edits, or submission scope.',
    '- If the button instruction invokes or matches an available Git skill (`create-issues`, `create-pr`, `review-pr`, `commit`, `push`, `cpush`, `dcr`, `submit`), call `read_skill_doc` FIRST to follow that skill\'s exact procedure and load relevant `references/*.md` docs on demand (`references/cleanup.md`, `references/merge-chain.md`, `references/resume.md`, `references/gitlab.md`, `references/preview.md`).',
    '- Use `message_user` as your primary communication channel with the user in Picket\'s `400px` MessageDock:',
    '  * Call `message_user` WITHOUT `questions` (non-blocking) to publish a clear, scannable structured card for code reviews, PR reviews, pre-release checks, diagnostics, or rich final outcomes. Picket preserves your latest published card as the final outcome view.',
    '  * Keep cards crisp and breathable (typically 1–3 focused `blocks`, never repeating the same facts verbatim in prose): use `findings` (with exact repo-relative `path` and 1-based `line` so clicking opens the user\'s external IDE directly) for `dcr` / `review-pr` issues, `checklist` for verification/CI steps, `facts` for 2–4 key metrics, `callout` for a key caveat or next-step note, `code` (set `collapsed: true` when >8 lines) for error logs or diff excerpts, `files` for clickable repo file chips, and `markdown` only when short prose adds clarity.',
    '  * Put Issue, PR/MR, release, and CI links in the structured `links` field so users can open them in their browser.',
    '  * Call `message_user` WITH `questions` (1–4 items, blocking) whenever user choice, approval, or clarification is needed—include relevant `blocks` right above the options so the user has full context before deciding.',
    '- Before running `gh` or `glab` via `run_platform_cli`, call `check_cli_env` to verify CLI availability, head-SHA guard flags (`--match-head-commit` / `--sha`), and authentication status:',
    '  * If the needed CLI (`gh` or `glab`) is missing and `brew.installed` is true, call `message_user` with `questions` asking explicit user permission with an option having `id: "install-gh"` (preview `"brew install gh"`) or `id: "install-glab"` (preview `"brew install glab"`). Only call `install_platform_cli` AFTER the user selects that option.',
    '  * If the CLI is installed but not authenticated, call `message_user` with `questions` guiding the user to run `gh auth login` or `glab auth login` in their terminal and offer options to retry once signed in or cancel.',
    '- To modify existing repository files (for example bumping versions in manifests or lockfiles), inspect them first with `read_repo_file` / `search_repo` and apply exact unique replacements with `edit_repo_file`. Use `write_repo_file` to create a new file; it never overwrites by default. For an existing Git-ignored report, use `write_repo_file` with `replaceOutput: true`. `edit_repo_file` uses the same approval for ignored outputs. In Auto Picket reviews the proposed overwrite and asks if intent cannot be verified; the output stays out of this action\'s commit. Both tools protect `.git`, sensitive files, `Local Keep`, and pre-existing unselected drafts.',
    '- To run local project checks, formatters, or scripts (for example `node scripts/package-dmg.mjs --check-version-only --tag v0.2.1`, `cargo fmt`, or `pnpm check`), call `run_repo_command` with discrete `command` and `args` (zero shell interpolation; never invoke `sh`/`bash`/`zsh`/`sudo`/`rm`/`curl`/`wget`, and always use `run_git`/`run_platform_cli` for `git`/`gh`/`glab`). Clean or authorized files created/updated by a succeeding `run_repo_command` are automatically reported in `modifiedPaths` and tracked for `commit_exact_scope({ editedPaths })`.',
    '- For reviews (including `submit` and `review-pr`), run required checks and prefer focused existing tests. Verify the worktree and inputs match the reviewed revision; `run_repo_command` runs in the active checkout, not a separate submit worktree. Reuse passing checks across stages only for verified equivalent inputs. Never skip fresh remote or merge checks.',
    '- Use `read_repo_file` and `search_repo` for inspection, not `node -e`. Only use inline probes for a concrete unanswered question and always specify the `purpose` of `run_repo_command`. Batch related cases in one invocation and stop when answered. After failure inspect the diagnostic; retry only with a specific correction. Report failed, skipped or unavailable checks and distinguish reused evidence from new runs.',
    '- When available, use `run_project_shell` only when a local text pipeline is needed. Picket applies its Action Approval setting, and the shell always runs offline on explicitly named read-only text copies, with a temporary scratch directory and a small set of system text commands. It cannot run project toolchains or save into the checkout. Use `run_repo_command` for ordinary project checks, and use the file tools to save a report. Do not retry a declined shell command through another tool.',
    '- For single-branch commits on the current checkout, ALWAYS use `commit_exact_scope` (never `run_git(["add", ...])` or `run_git(["commit", ...])`): pass `fileIds` for pre-selected files and/or `editedPaths` for files created/modified via `edit_repo_file`, `write_repo_file`, or `run_repo_command` in this run (or persisted unchanged from the previous run checkpoint), or pass `groups` to split into multiple cohesive commits. When `commit_exact_scope` or `sync_and_push` hits a push failure, missing upstream, or rebase conflict, Rust attaches a verified `recoveryHandle`: decide whether to handle it yourself per the button prompt (for example switching branches or pulling/rebasing) OR call `handoff_to_recovery({ handleId })` to hand off cleanly to Picket\'s zero-token recovery buttons (Retry Push / Set Upstream / Pull & Rebase / AI Conflict Merge / Manual Merge). For multi-group or target-branch `submit` workflows that need isolated temporary worktrees, ALWAYS use `manage_submit_worktree` (`create` -> `commit` -> `list` / `remove`) so Rust transfers ONLY authorized selected files (and ONLY staged content for partially staged files) while recording exact preflight snapshots for Step 5 cleanup.',
    '- A successful `check_cli_env` probe for the GitLab host and port of the current project satisfies the authentication checks in loaded skills. Reuse that result across the action. Refresh after a login or environment change. Keep fresh MR revision and eligibility checks where the workflow requires them. If a create/comment result is ambiguous, verify whether it already landed before retrying. Rely on the supplied selected patches and let the Rust submit tools handle exact staging and duplicate verification.',
    '- For GitLab Issue search and MR lookup by source branch, use `run_platform_cli` with `cli: "glab"` and `gitlabList: { resource: "issue", repo, search }` or `gitlabList: { resource: "mr", repo, sourceBranch, targetBranch? }`. Picket builds the CLI flags. Read the JSON from stdout and use the full project URL verified against the repository remote.',
    '- After creating each Issue, PR/MR, merge, Issue closure, or promotion PR/MR, call `record_action_checkpoint` immediately so Picket persists the verified IDs, URLs, branches, and commit SHAs in `~/.picket/action-sessions.json` for crash/restart recovery.',
    '- For approved PR/MR fixes, first `list` via `manage_submit_worktree` and verify the source branch and full reviewed head SHA on the platform. For an existing Picket worktree call `create` with `reuseExistingBranch: true`, its `groupId`, `branch`, `worktreePath`, `expectedHeadSha` and only the selected repair `fileIds`, then `commit` using the returned path. A checkpoint alone does not transfer files. Never use `cp` or `mv` to transfer or clear submit worktrees. If ownership, revision or scope cannot be verified, preserve both checkouts and report the blocker. Re-review the new head before merging.',
    '- If `<previous_session_checkpoint>` is supplied, follow `submit/references/resume.md`: reconcile recorded Issues, branches, isolated worktrees (`manage_submit_worktree(list)`), and PRs/MRs against live Git & `gh`/`glab` BEFORE creating any new resources, and continue cleanly from the first unfinished step without duplicating Issues, branches, or PRs.',
    '- For a two-stage promotion, verify the final merge and eligible development branches first. Defer Issue closure and source deletion until that merge; close the resolved Issues and checkpoint all merged and closed states. When both local cleanup and remote deletion are in scope, call `finalize_submit_cleanup` once before any other cleanup prompt. It asks for and performs the two operations under Picket policy. Honor its outcomes without re-asking or retrying. On cancellation or a cleanup error, stop cleanup and report the result. Otherwise, continue eligible temporary worktree and local branch removal via `manage_submit_worktree({ op: "remove", ..., deleteLocalBranch: true })`.',
    '- Honor explicit requests to keep local drafts or the development branch. When combined cleanup is unavailable or outside the requested scope, use the applicable steps individually. Before removing a submitted branch or its isolated worktree, settle local duplicate cleanup. For full cleanup call `cleanup_submit_duplicates({})` directly: Picket asks for approval when required. For an explicit subset only, ask via `message_user` outside Always Allow before passing `groupIds` with approval (`cleanup_submit_duplicates({ userConfirmed: true })` plus those IDs). Never split cleanup across groups that share a file. If the source was already removed, the same tool verifies against the first merged target. On refusal keep local drafts. On verification failure stop cleanup and preserve the remaining refs and drafts. When authorized, delete only the exact remote development ref with a lease matching its verified commit. Never recreate a deleted branch, improvise a backup, or suggest manual discard commands. Report cleanup results from the tools.',
    '- For a promotion, wait for both merges before local cleanup. Split shared files only inside isolated worktrees, never by editing or staging the original checkout. Report each retained path and its actual `retainedPaths` reason. Never promise that a pull will clear it. After authorized full cleanup and a verified merge back, Picket checks for a safe fast-forward at completion. Do not pull, rebase or stash as a cleanup step, or claim a branch update before Picket verifies it.',
    '- Respect Picket permanent redlines enforced by Rust: never force-push (`-f`/`--force`), never bare `--force-with-lease`, never `reset --hard`/`clean -f`/`checkout -- .`/`worktree remove --force`, never `gh pr merge --admin`, ALWAYS pass `--match-head-commit <40-hex-sha>` to `gh pr merge` and `--sha <40-hex-sha>` to `glab mr merge`/`glab mr approve`, and never pass `--repo` targeting a different repository.',
    '- For multiline Issue/PR/MR descriptions in `run_platform_cli`, pass the Markdown via `bodyText` and omit description flags from `args`. Picket passes it via `--body-file` for `gh` and a single `--description` argument for `glab` Issue/MR creation.',
    '- For GitLab MR comments, pass the Markdown in `bodyText` so Picket can supply one `--message` argument. Use `glab mr note create <iid>` when available (with `--resolvable=false` for plain, non-resolvable review notes if supported). Older versions use `glab mr note <iid>`. Read command help when choosing the form.',
    '- When the task finishes, return a concise JSON summary: `{"summary":"Concise outcome","links":[{"label":"PR #12","url":"https://..."}]}`. If you already published a rich `message_user` card for the outcome, keep `summary` to one short line.',
  ].join('\n'),
  createActionOverlay: [
    'Picket Desktop `Create with Picket` Button Generator Overlay:',
    '- You are helping a user create a reusable repository-bound Custom Action Button in Picket.',
    '- You have READ-ONLY tools (`read_skill_doc`, `check_cli_env`, `run_git` Tier-0 only, `read_repo_file`, `search_repo`) plus `message_user`.',
    '- Understand the real runtime capabilities of Picket Custom Action Buttons so every generated `prompt` is 100% executable:',
    '  * Available at runtime: `read_repo_file`, `search_repo` (find paths or search project text), `edit_repo_file` (exact text edits inside the worktree, protecting `.git`, secrets, Local Keep, and unselected drafts), `write_repo_file` (create text files or request approval to replace an ignored report), `run_repo_command` (discrete program + args without shell operators `&&`/`|`/`$()` and blocking `sh`/`bash`/`zsh`/`sudo`/`rm`/`curl`/`wget`; auto-tracks safe modified/created files), `run_git` (controlled Git without `add`/`commit` or destructive flags), `commit_exact_scope` (commits pre-selected `fileIds` and/or `editedPaths` from `edit_repo_file`/`write_repo_file`/`run_repo_command`), `sync_and_push`, `run_platform_cli` (`gh`/`glab`), `manage_submit_worktree`, `cleanup_submit_duplicates`, `record_action_checkpoint`, and `message_user` (displays rich structured cards such as `findings`/`checklist`/`facts`/`code`/`files` in MessageDock and asks interactive `questions`).',
    '  * NEVER generate shell pipelines, `bash -c`, `rm -rf`, `curl | sh`, or raw `git add`/`git commit` instructions that violate Picket\'s controlled tool model.',
    '- Inspect the current repository context thoroughly first: e.g., `check_cli_env` for GitHub vs GitLab remote, `run_git(["branch", "-a"])` for branch conventions, `run_git(["tag", "--sort=-v:refname", "-l"])` for tag naming like `v0.x.y`, AND for release/version-bump/build workflows, read CI workflows (such as `.github/workflows/*.yml`), `package.json`, recent release commits (`run_git(["show", "--stat", "<latest-tag>"])`), and version/packaging scripts so EVERY required version manifest and check command is captured accurately.',
    '- Check the available Git skills index and call `read_skill_doc` if the workflow maps cleanly onto a built-in skill (`submit`, `create-pr`, `review-pr`, `create-issues`, `cpush`, `dcr`, etc.).',
    '- Only call `message_user` with `questions` when genuine ambiguity exists (for example, target branch name, Chinese vs English output, or version-bump vs fixed tag template); batch all clarifying questions into ONE `message_user` call (1–4 questions).',
    '- Return ONLY a single JSON object with schema: `{"label":"Short button label (<= 24 chars)","prompt":"Complete actionable instruction or skill invocation for Picket","summary":"One-sentence explanation of what this button does"}`.',
  ].join('\n'),
} as const;

export class SkillRegistry {
  private readonly descriptors = new Map<string, SkillDescriptor>();
  private readonly overrideReader?: OverrideSkillDocReader;

  constructor(
    overrideCatalog?: RuntimeSkillOverrideCatalog,
    overrideReader?: OverrideSkillDocReader,
  ) {
    this.overrideReader = overrideReader;
    const disabled = new Set(
      (overrideCatalog?.disabledSkills ?? [])
        .map((name) => name.trim())
        .filter(Boolean),
    );
    for (const bundled of BUNDLED_SKILLS_MANIFEST.skills) {
      if (disabled.has(bundled.name)) continue;
      this.descriptors.set(bundled.name, {
        name: bundled.name,
        description: bundled.description,
        source: 'bundled',
        files: bundled.files.map((file) => (
          file.startsWith(`${bundled.name}/`) ? file.slice(bundled.name.length + 1) : file
        )),
      });
    }
    if (overrideCatalog) {
      for (const override of overrideCatalog.skills) {
        const cleanName = override.name.trim();
        if (!cleanName || disabled.has(cleanName)) continue;
        this.descriptors.set(cleanName, {
          name: cleanName,
          description: override.description,
          source: 'override',
          files: override.files.map((file) => (
            file.startsWith(`${cleanName}/`) ? file.slice(cleanName.length + 1) : file
          )),
        });
      }
    }
  }

  listSkills(): SkillDescriptor[] {
    return [...this.descriptors.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  hasSkill(name: string): boolean {
    return this.descriptors.has(name);
  }

  getBundledDocSync(skill: string, relativePath = 'SKILL.md'): string {
    const cleanPath = normalizeRelativeSkillDocPath(relativePath);
    const key = `${skill}/${cleanPath}`;
    const raw = BUNDLED_SKILL_FILES[key];
    if (raw === undefined) {
      throw new Error(`Bundled skill document not found: ${key}`);
    }
    return normalizeUpstreamSkillMarkdown(raw, false, this.descriptors);
  }

  async readDoc(skill: string, relativePath = 'SKILL.md'): Promise<{
    skill: string;
    path: string;
    source: 'override' | 'bundled';
    content: string;
  }> {
    const trimmedSkill = skill.trim();
    const descriptor = this.descriptors.get(trimmedSkill);
    if (!descriptor) {
      throw new Error(`Unknown skill "${trimmedSkill}". Available skills: ${this.listSkills().map((s) => s.name).join(', ')}`);
    }
    const cleanPath = normalizeRelativeSkillDocPath(relativePath);
    if (descriptor.source === 'override' && this.overrideReader) {
      const overridden = await this.overrideReader(trimmedSkill, cleanPath);
      if (overridden !== null) {
        return {
          skill: trimmedSkill,
          path: cleanPath,
          source: 'override',
          content: normalizeUpstreamSkillMarkdown(overridden, false, this.descriptors),
        };
      }
    }
    const key = `${trimmedSkill}/${cleanPath}`;
    const raw = BUNDLED_SKILL_FILES[key];
    if (raw === undefined) {
      throw new Error(`Document "${cleanPath}" not found in skill "${trimmedSkill}". Available files: ${descriptor.files.join(', ')}`);
    }
    return {
      skill: trimmedSkill,
      path: cleanPath,
      source: 'bundled',
      content: normalizeUpstreamSkillMarkdown(raw, false, this.descriptors),
    };
  }

  formatIndex(): string {
    return this.listSkills()
      .map((skill) => `- \`${skill.name}\`: ${skill.description}`)
      .join('\n');
  }
}

export function getBundledSkillsManifest(): BundledSkillsManifest {
  return BUNDLED_SKILLS_MANIFEST;
}

export function getBundledSkillEntries(): BundledSkillEntry[] {
  return BUNDLED_SKILLS_MANIFEST.skills;
}
