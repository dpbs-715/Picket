import { describe, expect, it } from 'vitest';
import {
  decodeMessageUserCard,
  formatMessageUserResponseForModel,
  hasMessageQuestions,
} from '../../shared/message-user-protocol';
import type { ProbeEvent } from '../../shared/pi-protocol';
import { sanitizeProviderError } from '../src/providers';
import {
  SkillRegistry,
  getBundledSkillsManifest,
  normalizeUpstreamSkillMarkdown,
} from '../src/skills';
import { ToolBridge, createMessageUserTool, createRunPlatformCliTool } from '../src/tools';

describe('Dual-layer Git skill registry & upstream normalization', () => {
  it('bundles all 8 Git skills with references and normalizes {{REPO_ROOT}} links', async () => {
    const manifest = getBundledSkillsManifest();
    const names = manifest.skills.map((s) => s.name).sort();
    expect(names).toEqual([
      'commit',
      'cpush',
      'create-issues',
      'create-pr',
      'dcr',
      'push',
      'review-pr',
      'submit',
    ]);

    const registry = new SkillRegistry();
    const cpush = await registry.readDoc('cpush', 'SKILL.md');
    expect(cpush.source).toBe('bundled');
    expect(cpush.content).toContain('skill://commit/SKILL.md');
    expect(cpush.content).toContain('skill://push/SKILL.md');
    expect(cpush.content).not.toContain('{{REPO_ROOT}}');

    const mergeChain = await registry.readDoc('submit', 'references/merge-chain.md');
    expect(mergeChain.source).toBe('bundled');
    expect(mergeChain.content).toContain('skill://review-pr/SKILL.md');

    const approvalRestore = await registry.readDoc('review-pr', 'references/approval-restoration.md');
    expect(approvalRestore.content).toContain('glab mr approve');

    await expect(registry.readDoc('dcr', '../commit/SKILL.md')).rejects.toThrow(/stay inside/);
    await expect(registry.readDoc('nonexistent', 'SKILL.md')).rejects.toThrow(/Unknown skill/);
  });

  it('prefers runtime override layer over bundled skills while falling back cleanly', async () => {
    const registry = new SkillRegistry(
      {
        sourceRepo: 'https://github.com/dpbs-715/skills',
        sourceCommit: 'deadbeef',
        skills: [
          { name: 'dcr', description: 'Hot-synced DCR', files: ['SKILL.md'] },
        ],
      },
      async (skill, path) => {
        if (skill === 'dcr' && path === 'SKILL.md') {
          return '---\nname: dcr\ndescription: Hot-synced DCR\n---\n\n# Hot DCR\nSee {{REPO_ROOT}}/skills/review-pr/SKILL.md';
        }
        return null;
      },
    );

    const dcr = await registry.readDoc('dcr', 'SKILL.md');
    expect(dcr.source).toBe('override');
    expect(dcr.content).toContain('# Hot DCR');
    expect(dcr.content).toContain('skill://review-pr/SKILL.md');

    const commit = await registry.readDoc('commit', 'SKILL.md');
    expect(commit.source).toBe('bundled');

    expect(normalizeUpstreamSkillMarkdown('See {{REPO_ROOT}}/skills/dcr/SKILL.md')).toBe('See skill://dcr/SKILL.md');
  });

  it('follows packaged rule links without granting access to a disabled skill', async () => {
    const path = 'references/picket-rules/engineering/RULES.md';
    const docs = new Map([
      ['SKILL.md', `See [rules](skill://dcr/${path}#scope)`],
      [path, '[Optional]({{REPO_ROOT}}/skills/before-you-build/SKILL.md)'],
    ]);
    const registry = new SkillRegistry({
      skills: [{ name: 'dcr', description: 'Review', files: [...docs.keys()] }],
      disabledSkills: ['before-you-build'],
    }, async (name, file) => name === 'dcr' ? docs.get(file) ?? null : null);
    const rule = new URL((await registry.readDoc('dcr')).content.split('(')[1].split(')')[0]);
    const nested = await registry.readDoc(rule.hostname, rule.pathname.slice(1));
    expect(nested.source).toBe('override');
    expect(nested.content).toContain('unavailable skill document: before-you-build/SKILL.md');
    expect(nested.content).not.toContain('skill://before-you-build');
    await expect(registry.readDoc('before-you-build')).rejects.toThrow(/Unknown skill/);
    await expect(registry.readDoc('dcr', '../../rules/engineering/RULES.md')).rejects.toThrow(/stay inside/);
    const enabled = new SkillRegistry({
      skills: [
        { name: 'dcr', description: 'Review', files: [...docs.keys()] },
        { name: 'before-you-build', description: 'Assess scope', files: ['SKILL.md'] },
      ],
    }, async (name, file) => name === 'dcr' ? docs.get(file) ?? null : 'Assess scope');
    expect((await enabled.readDoc('dcr', path)).content).toContain('skill://before-you-build/SKILL.md');
    expect((await enabled.readDoc('before-you-build')).content).toBe('Assess scope');
  });

  it('removes disabled built-in skills from registry without falling back to bundled copies', async () => {
    const registry = new SkillRegistry({
      sourceRepo: 'https://github.com/dpbs-715/skills',
      sourceCommit: 'deadbeef',
      skills: [
        { name: 'commit', description: 'Synced commit', files: ['SKILL.md'] },
      ],
      disabledSkills: ['dcr', 'submit'],
    });

    expect(registry.hasSkill('dcr')).toBe(false);
    expect(registry.hasSkill('submit')).toBe(false);
    expect(registry.hasSkill('commit')).toBe(true);
    expect(registry.listSkills().map((s) => s.name)).not.toContain('dcr');
    expect(registry.formatIndex()).not.toContain('`dcr`');
    await expect(registry.readDoc('dcr', 'SKILL.md')).rejects.toThrow(/Unknown skill/);
  });
});

describe('GitLab structured list queries', () => {
  it('uses the controlled platform CLI for exact Issue and MR queries', async () => {
    const calls: ProbeEvent[] = [];
    const bridge = new ToolBridge(
      {
        requestId: 'gitlab-list',
        context: { repositoryId: 'r1', worktreeId: 'w1', sessionId: 's1', scopeVersion: 'v1' },
      },
      (event) => {
        if (event.type !== 'toolCall') return;
        calls.push(event);
        bridge.deliverToolResult({
          type: 'toolResult',
          requestId: event.requestId,
          callId: event.callId,
          ok: true,
          content: '[]',
        });
      },
    );
    const tool = createRunPlatformCliTool(bridge);
    const repo = 'https://gitlab.example.test:8807/group/project';

    await expect(tool.execute('issue', {
      cli: 'glab',
      gitlabList: { resource: 'issue', repo, search: 'menu import' },
    })).resolves.toMatchObject({ isError: false });
    await expect(tool.execute('mr', {
      cli: 'glab',
      gitlabList: { resource: 'mr', repo, sourceBranch: 'release/v1.9', targetBranch: 'test' },
    })).resolves.toMatchObject({ isError: false });
    await expect(tool.execute('invalid', {
      cli: 'glab',
      args: ['issue', 'create'],
      gitlabList: { resource: 'issue', repo, search: 'menu import' },
    })).resolves.toMatchObject({ isError: true });

    expect(calls).toEqual([
      expect.objectContaining({
        toolName: 'run_platform_cli',
        args: { cli: 'glab', args: ['issue', 'list', '--repo', repo, '--output', 'json', '--all', '--search', 'menu import'] },
      }),
      expect.objectContaining({
        toolName: 'run_platform_cli',
        args: { cli: 'glab', args: ['mr', 'list', '--repo', repo, '--output', 'json', '--source-branch', 'release/v1.9', '--target-branch', 'test'] },
      }),
    ]);
  });
});

describe('message_user card decoding, formatting, and tool bridge forwarding', () => {
  it('decodes safe rich cards defensively, strips unsafe paths/links, and formats Q&A answers for the model', () => {
    // Rejects unsafe path escapes and .git paths in findings and files blocks:
    expect(decodeMessageUserCard({
      title: 'Unsafe finding path',
      blocks: [{
        type: 'findings',
        items: [{
          severity: 'low',
          title: 'Escape attempt',
          detail: 'Should reject ../ path.',
          path: '../outside/secret.env',
          line: 1,
        }],
      }],
    })).toBeUndefined();

    expect(decodeMessageUserCard({
      title: 'Unsafe file chip path',
      blocks: [{
        type: 'files',
        items: [{ path: '.git/config', badge: 'blocked' }],
      }],
    })).toBeUndefined();

    // Decodes all 7 rich blocks and strips unsafe javascript: links:
    const card = decodeMessageUserCard({
      tone: 'warning',
      title: 'Code review finished',
      subtitle: '2 findings across 3 files',
      blocks: [
        { type: 'markdown', content: 'Review completed on `feat/pay`.' },
        { type: 'callout', tone: 'warning', title: 'Action suggested', content: 'Address P1 before merging.' },
        {
          type: 'facts',
          items: [
            { label: 'Scope', value: '3 files', mono: true },
            { label: 'High risk', value: '1', tone: 'danger' },
          ],
        },
        {
          type: 'findings',
          items: [
            {
              severity: 'high',
              tag: 'P1',
              title: 'Plaintext secret logged',
              detail: 'Redact payload before logging.',
              path: 'src/api/pay.ts',
              line: 46,
            },
            {
              severity: 'low',
              title: 'General observation',
              detail: 'Optional finding without file path.',
            },
          ],
          skipped: [{ path: 'pnpm-lock.yaml', reason: 'Lockfile' }],
        },
        {
          type: 'checklist',
          items: [{ status: 'pass', label: 'TypeScript check' }],
        },
        {
          type: 'code',
          title: 'tsc output',
          content: 'No errors',
          collapsed: false,
        },
        {
          type: 'files',
          items: [
            { path: 'src/api/pay.ts', line: 46, badge: 'M' },
          ],
        },
      ],
      links: [
        { label: 'PR #42', url: 'https://github.com/acme/demo/pull/42' },
        { label: 'XSS', url: 'javascript:alert(1)' },
      ],
    });
    expect(card?.blocks).toHaveLength(7);
    const findingsBlock = card?.blocks?.[3];
    expect(findingsBlock?.type === 'findings' && findingsBlock.items[0].path).toBe('src/api/pay.ts');
    expect(findingsBlock?.type === 'findings' && findingsBlock.items[1].path).toBeUndefined();
    const filesBlock = card?.blocks?.[6];
    expect(filesBlock?.type === 'files' && filesBlock.items).toHaveLength(1);
    expect(card?.links).toEqual([
      { label: 'PR #42', url: 'https://github.com/acme/demo/pull/42' },
    ]);

    const request = {
      questions: [
        {
          id: 'q-1',
          header: 'Grouping',
          question: 'Group payment and docs separately?',
          options: [
            { id: 'split', label: 'Split into 2 PRs', description: 'Cleaner review', recommended: true, preview: 'PR 1: pay\nPR 2: docs' },
            { id: 'single', label: 'Single PR', description: 'Ship together' },
          ],
        },
      ],
    };
    expect(hasMessageQuestions(request)).toBe(true);

    const answeredText = formatMessageUserResponseForModel(request, {
      cancelled: false,
      answers: [{
        questionIndex: 0,
        questionId: 'q-1',
        header: 'Grouping',
        selectedOptionIds: ['split'],
        selectedLabels: ['Split into 2 PRs'],
      }],
      unanswered: [],
      dontAskAgain: true,
    });
    expect(answeredText).toContain('[Grouping] Split into 2 PRs (id=split)');
    expect(answeredText).toContain('do not ask again');

    const cancelledText = formatMessageUserResponseForModel(request, {
      cancelled: true,
      answers: [],
      unanswered: [0],
    });
    expect(cancelledText).toBe('User declined to answer questions.');
  });

  it('bridges message_user tool execution for both non-blocking display cards and blocking Q&A', async () => {
    const events: ProbeEvent[] = [];
    const bridge = new ToolBridge(
      {
        requestId: 'req-msg',
        context: { repositoryId: 'r1', worktreeId: 'w1', sessionId: 's1', scopeVersion: 'v1' },
      },
      (event) => {
        events.push(event);
        if (event.type === 'toolCall') {
          const args = event.args as { questions?: unknown[] };
          if (args.questions?.length) {
            bridge.deliverToolResult({
              type: 'toolResult',
              requestId: 'req-msg',
              callId: event.callId,
              ok: true,
              content: '{}',
              details: {
                cancelled: false,
                answers: [{
                  questionIndex: 0,
                  questionId: 'q-1',
                  header: 'CLI Install',
                  selectedOptionIds: ['brew-install'],
                  selectedLabels: ['Install gh with Homebrew'],
                }],
                unanswered: [],
              },
            });
          } else {
            bridge.deliverToolResult({
              type: 'toolResult',
              requestId: 'req-msg',
              callId: event.callId,
              ok: true,
              content: 'Message displayed to user in Picket MessageDock.',
            });
          }
        }
      },
    );

    const tool = createMessageUserTool(bridge);

    // 1. Non-blocking display call:
    const displayResult = await tool.execute('call-display', {
      tone: 'success',
      title: 'Checks passed',
      blocks: [{ type: 'checklist', items: [{ status: 'pass', label: 'cargo test' }] }],
    });
    expect(displayResult.isError).toBeFalsy();
    expect((displayResult.content[0] as { text: string }).text).toContain('Message displayed');

    // 2. Blocking question call:
    const result = await tool.execute('call-1', {
      title: 'Install GitHub CLI?',
      questions: [{
        header: 'CLI Install',
        question: 'GitHub CLI (`gh`) is missing. Install via Homebrew?',
        options: [
          { id: 'brew-install', label: 'Install gh with Homebrew', description: 'Runs `brew install gh`', recommended: true },
          { id: 'draft-only', label: 'Draft only', description: 'Generate content without remote writes' },
        ],
      }],
    });
    expect(result.isError).toBeFalsy();
    expect(result.content[0]).toMatchObject({ type: 'text' });
    expect((result.content[0] as { text: string }).text).toContain('Install gh with Homebrew (id=brew-install)');
    expect(events.filter((e) => e.type === 'toolCall' && e.toolName === 'message_user')).toHaveLength(2);
  });

  it('surfaces localized actionable guidance when a model does not support tool calling', () => {
    const spec = {
      provider: 'ollama' as const,
      apiFormat: 'openai-completions' as const,
      modelId: 'tiny-local',
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: '',
    };
    const enMsg = sanitizeProviderError(new Error('400 model tiny-local does not support tools'), spec, 'en');
    const zhMsg = sanitizeProviderError(new Error('400 model tiny-local does not support tools'), spec, 'zh');
    expect(enMsg).toContain('does not support tool calling');
    expect(zhMsg).toContain('不支持工具调用');
  });
});
