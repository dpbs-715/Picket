import type { AgentTool } from '@earendil-works/pi-agent-core';
import { PI_RUNTIME } from '../../../shared/generated/PiRuntime';
import type { ToolBridge } from './bridge';
import { outputSelection } from './command-output';

export function createEditRepoFileTool(
  bridge: ToolBridge,
): AgentTool<any, { path: string }> {
  return {
    name: 'edit_repo_file',
    label: 'Edit Repository File',
    description: 'Apply one or more exact, disjoint text replacements to an existing UTF-8 project file in one edit. Use `edits` for multiple replacements against the original file. Preserves CRLF and refuses protected files, staged or unselected drafts, and ambiguous targets. Picket records allowed edits for `commit_exact_scope({ editedPaths, message })`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['path'],
      properties: {
        path: {
          type: 'string',
          description: 'Repository-relative path of the existing text file to modify (no leading slash, no `..`, never inside `.git`).',
        },
        oldText: {
          type: 'string',
          description: 'Exact existing text snippet to replace. Must match exactly once in the file; read the file with `read_repo_file` first if unsure.',
        },
        newText: {
          type: 'string',
          description: 'Exact replacement text to substitute for `oldText`.',
        },
        edits: {
          type: 'array', minItems: 1, maxItems: 16,
          description: 'Non-overlapping replacements against the original file. Omit top-level oldText and newText when using this list.',
          items: {
            type: 'object', additionalProperties: false, required: ['oldText', 'newText'],
            properties: { oldText: { type: 'string' }, newText: { type: 'string' } },
          },
        },
      },
    },
    executionMode: 'sequential',
    async execute(_toolCallId, params, signal) {
      const path = typeof params?.path === 'string' ? params.path : '';
      if (!path || (params.edits === undefined && (typeof params.oldText !== 'string' || typeof params.newText !== 'string'))) {
        return {
          content: [{ type: 'text', text: 'Supply `path` and either `edits` or an `oldText`/`newText` pair.' }],
          details: { path },
          isError: true,
        };
      }
      const response = await bridge.invokeHostTool('edit_repo_file', { ...params, path }, signal);
      return {
        content: [{ type: 'text', text: response.content }],
        details: { path },
        isError: response.isError || !response.ok,
      };
    },
  };
}

export function createWriteRepoFileTool(
  bridge: ToolBridge,
): AgentTool<any, { path: string }> {
  return {
    name: 'write_repo_file',
    label: 'Write Repository File',
    description: 'Create a new UTF-8 project file without overwriting existing files. For an existing Git-ignored output (such as a report), set replaceOutput to request an overwrite; Picket reviews it in Auto or asks if it cannot verify the intent. The output is not eligible for this action’s commit. Use edit_repo_file for targeted changes to existing source files.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['path', 'content'],
      properties: {
        path: {
          type: 'string',
          description: 'Repository-relative path. Creates parent directories for a new file. Existing files are refused unless this is an eligible ignored output and replaceOutput is true.',
        },
        content: {
          type: 'string',
          description: 'Complete UTF-8 text content (up to 256 KB, no NUL bytes).',
        },
        replaceOutput: {
          type: 'boolean',
          description: 'Optional; request approval to replace an existing ignored text output. Does not authorize changes to an unselected draft or Local Keep.',
        },
      },
    },
    executionMode: 'sequential',
    async execute(_toolCallId, params, signal) {
      const path = typeof params?.path === 'string' ? params.path : '';
      const content = typeof params?.content === 'string' ? params.content : null;
      if (!path || content === null) {
        return {
          content: [{ type: 'text', text: 'write_repo_file requires non-empty `path` and string `content`.' }],
          details: { path },
          isError: true,
        };
      }
      const response = await bridge.invokeHostTool(
        'write_repo_file',
        { path, content, ...(params.replaceOutput === true ? { replaceOutput: true } : {}) },
        signal,
      );
      return {
        content: [{ type: 'text', text: response.content }],
        details: { path },
        isError: response.isError || !response.ok,
      };
    },
  };
}

const INLINE_PROBE_REMINDER_AT = 3;

function isInlineNodeCommand(command: string, args: string[]): boolean {
  if (command !== 'node') return false;
  for (const arg of args) {
    if (!arg.startsWith('-') || arg === '--') break;
    if (/^(-[ep]|--(?:eval|print)(?:=|$))/.test(arg)) return true;
  }
  return false;
}

export function createRunRepoCommandTool(
  bridge: ToolBridge,
): AgentTool<any, { command: string; args: string[] }> {
  // One tool instance per action. Different snippets can still repeat the same investigation.
  let inlineProbes = 0;
  return {
    name: 'run_repo_command',
    label: 'Run Local Repository Command',
    description: 'Run a local executable inside the active worktree with discrete `command` and `args` (zero shell interpolation; never pass `&&`, `|`, redirects, or shell scripts). Run only commands within the requested task. Permanently blocks shells (`sh`/`bash`/`zsh`), destructive/privileged/network binaries (`sudo`/`rm`/`mv`/`curl`/`wget`), and Picket-guarded CLIs (`git`/`gh`/`glab`/`brew`). Never copy files to an isolated submit worktree; use `manage_submit_worktree` for transfers. Falls back to bundled Node automatically when `command` is `node`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['command'],
      properties: {
        output: outputSelection,
        command: {
          type: 'string',
          description: 'Bare executable name on PATH (e.g. `node`, `pnpm`, `cargo`, `python3`) or a `./`-relative worktree executable.',
        },
        args: {
          type: 'array',
          items: { type: 'string' },
          description: 'Discrete argument vector passed directly to `command` without shell expansion (for example `["scripts/package-dmg.mjs", "--check-version-only", "--tag", "v0.2.1"]`).',
        },
        purpose: {
          type: 'string',
          enum: PI_RUNTIME.repoCommandPurposes,
          description: 'Select the purpose shown in the timeline, especially for inline scripts. This does not grant approval.',
        },
        timeoutSecs: {
          type: 'integer',
          minimum: 5,
          maximum: 180,
          description: 'Optional execution timeout in seconds (default 90, clamped to 5..180).',
        },
      },
    },
    executionMode: 'sequential',
    async execute(_toolCallId, params, signal) {
      const command = typeof params?.command === 'string' ? params.command.trim() : '';
      const args = Array.isArray(params?.args)
        ? params.args.filter((item: unknown): item is string => typeof item === 'string')
        : [];
      if (!command) {
        return {
          content: [{ type: 'text', text: 'Missing required non-empty `command` string.' }],
          details: { command: '', args: [] },
          isError: true,
        };
      }
      const payload: Record<string, unknown> = { command, args };
      if (params.output) payload.output = params.output;
      if (PI_RUNTIME.repoCommandPurposes.includes(params?.purpose)) payload.purpose = params.purpose;
      if (typeof params?.timeoutSecs === 'number' && Number.isFinite(params.timeoutSecs)) {
        payload.timeoutSecs = Math.min(180, Math.max(5, Math.trunc(params.timeoutSecs)));
      }
      const response = await bridge.invokeHostTool('run_repo_command', payload, signal);
      const content = [{ type: 'text' as const, text: response.content }];
      if (isInlineNodeCommand(command, args) && ++inlineProbes === INLINE_PROBE_REMINDER_AT) {
        content.push({
          type: 'text',
          text: 'Picket: Several inline Node scripts have been requested. For reviews, use existing tests and repository tools. Stop if the question is answered; batch any remaining cases. Do not skip required checks.',
        });
      }
      return {
        content,
        details: { command, args },
        isError: response.isError || !response.ok,
      };
    },
  };
}
