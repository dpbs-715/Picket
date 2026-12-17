import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import type { SkillRegistry } from '../skills';
import type { ToolBridge } from './bridge';

export function createReadSkillDocTool(registry: SkillRegistry): AgentTool<any, { skill: string; path: string; source: string }> {
  return {
    name: 'read_skill_doc',
    label: 'Read Skill Document',
    description: 'Read a skill or a reference document from the active registry. For `skill://NAME/PATH` links, pass NAME as skill and PATH as path, including any nested rule directories but omitting #fragments.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['skill'],
      properties: {
        skill: {
          type: 'string',
          description: 'Skill name from the available skills index (for example `dcr`, `commit`, `submit`, `review-pr`).',
        },
        path: {
          type: 'string',
          description: 'Relative path inside the skill directory. Defaults to `SKILL.md`; use e.g. `references/merge-chain.md` for reference docs.',
        },
      },
    },
    executionMode: 'parallel',
    async execute(_toolCallId, params) {
      const skill = typeof params?.skill === 'string' ? params.skill : '';
      const path = typeof params?.path === 'string' ? params.path : 'SKILL.md';
      try {
        const doc = await registry.readDoc(skill, path);
        return {
          content: [{ type: 'text', text: doc.content }],
          details: { skill: doc.skill, path: doc.path, source: doc.source },
        };
      } catch (error) {
        return {
          content: [{ type: 'text', text: error instanceof Error ? error.message : 'Failed to read skill document' }],
          details: { skill, path, source: 'error' },
          isError: true,
        };
      }
    },
  };
}

export function createReadRepoFileTool(bridge: ToolBridge): AgentTool<any, { path: string; rev?: string }> {
  return {
    name: 'read_repo_file',
    label: 'Read Repository File',
    description: 'Read a line slice from a repository-relative text file in the active worktree (or at a Git revision such as `HEAD`). The result says which startLine to use to continue. A Local Keep label marks a file you can reference without gaining permission to edit or commit it.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['path'],
      properties: {
        path: {
          type: 'string',
          description: 'Repository-relative path (no leading slash, no `..`, never inside `.git`).',
        },
        startLine: {
          type: 'integer',
          minimum: 1,
          description: '1-based starting line number (default 1).',
        },
        endLine: {
          type: 'integer',
          minimum: 1,
          description: '1-based inclusive ending line number (capped to 250 lines per call).',
        },
        rev: {
          type: 'string',
          description: 'Optional Git revision such as `HEAD` to read the committed version instead of the working tree.',
        },
      },
    },
    executionMode: 'parallel',
    async execute(_toolCallId, params, signal): Promise<AgentToolResult<{ path: string; rev?: string }>> {
      const path = typeof params?.path === 'string' ? params.path : '';
      if (!path) {
        return {
          content: [{ type: 'text', text: 'Missing required `path` argument.' }],
          details: { path: '' },
          isError: true,
        };
      }
      const args: Record<string, unknown> = { path };
      if (typeof params?.startLine === 'number' && Number.isFinite(params.startLine)) {
        args.startLine = Math.max(1, Math.trunc(params.startLine));
      }
      if (typeof params?.endLine === 'number' && Number.isFinite(params.endLine)) {
        args.endLine = Math.max(1, Math.trunc(params.endLine));
      }
      if (typeof params?.rev === 'string' && params.rev.trim()) {
        args.rev = params.rev.trim();
      }
      const response = await bridge.invokeHostTool('read_repo_file', args, signal);
      return {
        content: [{ type: 'text', text: response.content }],
        details: { path, ...(typeof args.rev === 'string' ? { rev: args.rev } : {}) },
        isError: response.isError || !response.ok,
      };
    },
  };
}

export function createReadScopeDiffTool(bridge: ToolBridge): AgentTool<any, { path: string }> {
  return {
    name: 'read_scope_diff',
    label: 'Read Authorized Scope Diff',
    description: 'Read a bounded line slice from the exact authorized unified diff of a selected file in the current review scope (for partially staged files, this returns ONLY the staged diff hunks). Use this whenever an inline patch was truncated or omitted.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['path'],
      properties: {
        path: {
          type: 'string',
          description: 'Exact repository-relative path of a file in the current review scope.',
        },
        startLine: {
          type: 'integer',
          minimum: 1,
          description: '1-based starting line number inside the unified diff (default 1).',
        },
        endLine: {
          type: 'integer',
          minimum: 1,
          description: '1-based inclusive ending line number inside the unified diff (capped to 250 lines per call).',
        },
      },
    },
    executionMode: 'parallel',
    async execute(_toolCallId, params, signal): Promise<AgentToolResult<{ path: string }>> {
      const path = typeof params?.path === 'string' ? params.path.trim() : '';
      if (!path) {
        return {
          content: [{ type: 'text', text: 'Missing required `path` argument.' }],
          details: { path: '' },
          isError: true,
        };
      }
      const args: Record<string, unknown> = { path };
      if (typeof params?.startLine === 'number' && Number.isFinite(params.startLine)) {
        args.startLine = Math.max(1, Math.trunc(params.startLine));
      }
      if (typeof params?.endLine === 'number' && Number.isFinite(params.endLine)) {
        args.endLine = Math.max(1, Math.trunc(params.endLine));
      }
      const response = await bridge.invokeHostTool('read_scope_diff', args, signal);
      return {
        content: [{ type: 'text', text: response.content }],
        details: { path },
        isError: response.isError || !response.ok,
      };
    },
  };
}

export function createSearchRepoTool(bridge: ToolBridge): AgentTool<any, { mode: string }> {
  return {
    name: 'search_repo',
    label: 'Search Repository',
    description: 'Find paths or search text across the current project. Custom Actions include non-ignored untracked files and mark Local Keep hits with localKeep: true. A hit does not authorize edits or commits. Restricted workflows search tracked files. Results include the scope and `truncated`; narrow the search if true. A textLossy hit is valid, but its snippet contains replacement characters for non-UTF-8 bytes.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        mode: { type: 'string', enum: ['content', 'files'], description: 'Use "files" to find paths (optionally with glob), or "content" (default) to search text.' },
        query: { type: 'string', description: 'Text to search for, required in content mode and omitted in files mode.' },
        pathPrefix: { type: 'string', description: 'Optional repository-relative file or directory; use `/` separators.' },
        glob: { type: 'string', maxLength: 256, description: 'Optional repository-relative path filter. Use "**/*{test,spec}*.ts" for alternatives or "!legacy/**" to exclude a directory. Works in both modes; omit query in files mode.' },
        output: { type: 'string', enum: ['matches', 'paths'], description: 'For content search, return lines (default) or only the matching paths.' },
        isRegex: { type: 'boolean', description: 'Use ripgrep regular expressions instead of literal text (default false).' },
        caseSensitive: { type: 'boolean', description: 'Use case-sensitive content matching (default true).' },
        maxResults: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum paths or matching lines to return (default 30).' },
      },
    },
    executionMode: 'parallel',
    async execute(_toolCallId, params, signal) {
      const mode = params?.mode ?? 'content';
      if (mode === 'content' && (typeof params?.query !== 'string' || !params.query.trim())) {
        return {
          content: [{ type: 'text', text: 'Content search requires a non-empty `query`. Use `mode: "files"` to find paths.' }],
          details: { mode },
          isError: true,
        };
      }
      const response = await bridge.invokeHostTool('search_repo', { ...params, mode }, signal);
      return {
        content: [{ type: 'text', text: response.content }],
        details: { mode },
        isError: response.isError || !response.ok,
      };
    },
  };
}
