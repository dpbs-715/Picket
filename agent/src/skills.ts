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

// The upstream CLI cleans a published branch before review. Picket's two-target
// workflow instead owns cleanup after promotion, including when a skill is synced.
function desktopSkillDoc(skill: string, path: string, content: string): string {
  if (skill !== 'submit' || !['SKILL.md', 'references/cleanup.md'].includes(path)) return content;
  const order = 'Picket Desktop overrides the cleanup timing below for two named targets only: verify both merges before step 5, then use `finalize_submit_cleanup` for combined cleanup.';
  return `${order}\n\n${content}`;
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
    'Picket Desktop: follow the button and user instructions using the available tools. Choose the simplest safe route. Continue in scope without narrating routine steps. Do not ask again for a settled choice or duplicate a host confirmation.',
    '- Read the applicable Git skill first via `read_skill_doc`; load relevant references on demand. Desktop tool and approval rules take precedence. `search_repo` and `read_scope_diff` do not widen the selected scope. Local Keep is read-only.',
    '- Use `message_user` with questions for real decisions, grouping outstanding choices together. Without questions it publishes a compact result card. Use `findings` with repo-relative path and 1-based line for reviews; put Issue, MR, release and CI links in `links`.',
    '- Inspect before editing with `read_repo_file` or `search_repo`. Use `edit_repo_file` for exact replacements and `write_repo_file` for new files (`replaceOutput: true` only for an ignored report, never committed). Protect secrets, `.git`, Local Keep and unselected drafts.',
    '- `run_repo_command` runs in the active checkout. Use discrete args and a `purpose` for scripts, checks and formatters. Picket tracks authorized edits to selected files, including successful formatter results. Continue with these files without requiring reselection. `run_project_shell` is offline for read-only text pipelines only.',
    '- For checks targeting a newly created worktree, pass its directory or manifest absolute path as a separate argument to the project command. For a separate baseline use `run_git worktree add --detach <fresh absolute temporary path> <revision>`. Use the returned `verificationWorktree` as `worktreePath` for local inspection, never `git -C`. From the original checkout request `worktree remove -- <verificationWorktree>` when done, independently of submit cleanup. Report `outputBackupDir` or the specific blocked files. Never delete or move files to bypass a refusal.',
    '- Run required checks; prefer focused existing tests. Batch related cases. When useful, request independent inspections together in one turn; wait for prerequisites before dependent writes. Reuse results only for verified equivalent inputs and environments. Report failed, skipped or unavailable checks. Diagnose failures and adapt within scope; never bypass a refusal. Verify uncertain writes before retrying.',
    '- Inspect the cause before retrying a failed command. If the preview omits it, use `read_command_output` with the returned `outputId` and suggested range, or search either stream. Do not rerun just to recover output. Rerun when new evidence is needed. A saved log is historical, not proof of current state.',
    '- Use `run_git` and `run_platform_cli` for Git and platform CLIs. Run `check_cli_env` once per host and port; refresh after environment or login changes. Reuse `supportsHeadShaGuard` from that check for merge flag support. For other flag questions use standalone help, e.g. `glab mr merge --help` without a target or other arguments. Guide login in the terminal. For a missing CLI, ask via `message_user` with option `install-gh` or `install-glab` and its Homebrew command preview before `install_platform_cli`.',
    '- Use `gitlabList` with the verified project URL for issue search and MR lookup. Read branch `protected` from `projects/<id>/repository/branches/<URL-encoded-branch>`, not `protected_branches`. A 403 here is not a failed merge. For GitLab notes and multiline Issue/PR/MR descriptions pass `bodyText` without description flags.',
    '- Respect live merge, approval, check and revision requirements. Use `--sha` for glab MR approval/merge and `--match-head-commit` for gh PR merge with the full reviewed SHA. Never force-push, discard drafts, use admin bypass or target another repository.',
    '- For current-checkout commits use `commit_exact_scope` with selected `fileIds` and/or tracked `editedPaths`, never git add/commit. For verified push or rebase failures, follow the button or use `handoff_to_recovery({ handleId })` with the returned `recoveryHandle`.',
    '- Treat a tool failure as evidence, not a reason to abandon the task. Check actual effects before retrying. Use another supported approach only within the same authorization; never bypass a refusal. Ask about unresolved intent, not routine mechanics. If blocked, report the original cause, verified progress and what would allow continuation.',
    '- For `awaitingResolution`, the host has already asked about this exact batch. Use `read_conflict_file` to compare versions and understand intent, ask via `message_user` only for real trade-offs, then use `write_conflict_resolution` for each file. Do not drop files or use patches or staging to bypass transfer. Verify the resulting isolated diff before continuing. Never report pending work as complete.',
    '- For isolated submissions use `manage_submit_worktree`. Transfer only selected files (staged content only for partial files). Split shared changes inside isolated worktrees, never by editing or staging the original checkout. Never use `cp` or `mv` to transfer files. For approved review fixes list owned worktrees first, then create with `reuseExistingBranch: true`, matching path, group, branch, reviewed `expectedHeadSha` and selected repair IDs. Re-review before merging.',
    '- Record verified milestones with `record_action_checkpoint` as they happen. Include `firstTarget` in the first submit checkpoint; for two targets add `workflowKind: "submitPromote"` and `finalTarget`. With `<previous_session_checkpoint>`, reconcile live Git, worktrees and platform state per `submit/references/resume.md`, then resume without duplicating writes.',
    '- For two targets, wait for both merges before local cleanup, Issue closure or source deletion. Checkpoint closed Issues and merged requests. Use `finalize_submit_cleanup` once for backup, verified duplicates and leased remote cleanup. Check each outcome. If cleanup is unavailable, blocked, or partial, report exactly what remains. Keep unresolved worktrees and branches for Continue Cleanup. Respect requests to keep drafts or branches. Never repeat confirmed effects.',
    '- Before removing a submitted branch or its isolated worktree, settle local duplicates. For separate full cleanup call `cleanup_submit_duplicates({})` directly. Use `groupIds` only for an explicitly requested subset; never split shared files. Picket can verify historical worktree receipts across interrupted runs. When cleanup evidence is missing, report which group needs review instead of repeating a rejected write. Delete only verified development refs with exact leases. Never recreate a deleted branch.',
    '- You own local cleanup while the tools are available. Nothing runs after your final answer. Inspect live Git state with `run_git` and choose the remaining steps. If appropriate, update the original branch with `merge --ff-only <fastForwardRef>` from the cleanup result. Do not pull, rebase or stash as a cleanup step. Never force-delete.',
    '- Use `manage_submit_worktree` or `run_git` (`worktree remove <owned path>`, `branch -d <submitted branch>`). Check `branchDeleted` and `branchNote` separately from worktree removal. Diagnose blockers, recheck actual effects and retry only unfinished operations after conditions change. Verify local refs and worktrees before finishing. Report verified merges separately from local sync, retained paths and remaining blockers. Never promise that a pull will clear it.',
    '- Finish with concise JSON: `{"summary":"Outcome","links":[{"label":"PR #12","url":"https://..."}]}`.',
  ].join('\n'),
  createActionOverlay: [
    'Picket Desktop `Create with Picket` Button Generator Overlay:',
    '- You are helping a user create a reusable repository-bound Custom Action Button in Picket.',
    '- You have READ-ONLY tools (`read_skill_doc`, `check_cli_env`, `run_git` inspection only, `read_command_output`, `read_repo_file`, `search_repo`) plus `message_user`. You can group independent inspections in a turn and read more from saved command output by outputId.',
    '- Understand the real runtime capabilities of Picket Custom Action Buttons so every generated `prompt` is 100% executable:',
    '  * Available at runtime: `read_repo_file`, `search_repo` (find paths or search project text), `edit_repo_file` (exact text edits inside the worktree, protecting `.git`, secrets, Local Keep, and unselected drafts), `write_repo_file` (create text files or request approval to replace an ignored report), `run_repo_command` (discrete program + args without shell operators `&&`/`|`/`$()` and blocking `sh`/`bash`/`zsh`/`sudo`/`rm`/`curl`/`wget`; auto-tracks safe modified/created files), `run_git` (controlled Git, including read-only reflog inspection and exact staging and commit in a current isolated transfer), `commit_exact_scope` (commits pre-selected `fileIds` and/or `editedPaths` from `edit_repo_file`/`write_repo_file`/`run_repo_command`), `sync_and_push`, `run_platform_cli` (`gh`/`glab`), `manage_submit_worktree`, `cleanup_submit_duplicates`, `record_action_checkpoint`, and `message_user` (displays rich structured cards such as `findings`/`checklist`/`facts`/`code`/`files` in MessageDock and asks interactive `questions`).',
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
    return desktopSkillDoc(skill, cleanPath, normalizeUpstreamSkillMarkdown(raw, false, this.descriptors));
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
          content: desktopSkillDoc(trimmedSkill, cleanPath, normalizeUpstreamSkillMarkdown(overridden, false, this.descriptors)),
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
      content: desktopSkillDoc(trimmedSkill, cleanPath, normalizeUpstreamSkillMarkdown(raw, false, this.descriptors)),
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
