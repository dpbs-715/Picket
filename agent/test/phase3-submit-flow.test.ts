import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { decodeCommand, type ProbeEvent, type RunCustomActionCommand } from '../../shared/pi-protocol';
import { SkillRegistry } from '../src/skills';
import { buildCustomActionPrompts, createTaskRunner } from '../src/tasks';

async function startMockOpenAiServer(
  handler: (body: Record<string, unknown>, callIndex: number) => {
    toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
    text?: string;
  },
): Promise<{ url: string; close: () => Promise<void> }> {
  let count = 0;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      count += 1;
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      const reply = handler(parsed, count);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      const id = `chatcmpl-${count}`;
      if (reply.toolCalls?.length) {
        const tcPayload = reply.toolCalls.map((tc, idx) => ({
          index: idx,
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
        }));
        res.write(`data: ${JSON.stringify({
          id,
          object: 'chat.completion.chunk',
          created: 1700000000,
          model: 'mock-model',
          choices: [{ index: 0, delta: { role: 'assistant', tool_calls: tcPayload }, finish_reason: null }],
        })}\n\n`);
        res.write(`data: ${JSON.stringify({
          id,
          object: 'chat.completion.chunk',
          created: 1700000000,
          model: 'mock-model',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
        })}\n\n`);
      } else {
        res.write(`data: ${JSON.stringify({
          id,
          object: 'chat.completion.chunk',
          created: 1700000000,
          model: 'mock-model',
          choices: [{ index: 0, delta: { role: 'assistant', content: reply.text ?? '' }, finish_reason: null }],
        })}\n\n`);
        res.write(`data: ${JSON.stringify({
          id,
          object: 'chat.completion.chunk',
          created: 1700000000,
          model: 'mock-model',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        })}\n\n`);
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Invalid server address');
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

const HEAD_SHA = '1111111111111111111111111111111111111111';
const PROMO_SHA = '2222222222222222222222222222222222222222';

const chineseSubmit: RunCustomActionCommand = {
  type: 'runCustomAction',
  requestId: 'req-submit',
  context: { repositoryId: 'r1', worktreeId: 'w1', sessionId: 's1', scopeVersion: 'v1' },
  model: {
    provider: 'openai',
    apiFormat: 'openai-completions',
    modelId: 'mock-model',
    baseUrl: 'http://127.0.0.1:9999/v1',
    apiKey: 'sk-test',
  },
  branch: 'main',
  detached: false,
  remoteBranches: ['origin/main', 'origin/v1.9.0', 'origin/test', 'origin/41-fix-denglu-chaoshi'],
  actionLabel: 'Submit to v1.9.0 then test',
  actionPrompt: 'submit -ch to v1.9.0 then test',
  extraPrompt: '',
  selectedFiles: [],
  unselectedPaths: [],
  localKeepPaths: [],
  locale: 'zh',
  commitLanguage: 'zh',
};

describe('Phase 3 submit full-chain sidecar tools and resume checkpoint', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) {
      await closers.pop()!();
    }
  });

  it('injects the previous checkpoint and preserves the Chinese commit preference', () => {
    const raw: RunCustomActionCommand = {
      ...chineseSubmit,
      previousCheckpoint: 'Previous runId=run-old status=interrupted\nPR #101: https://github.com/acme/demo/pull/101',
    };
    const decoded = decodeCommand(JSON.stringify(raw)) as RunCustomActionCommand;
    expect(decoded.previousCheckpoint).toContain('run-old');

    const { systemPrompt, userPrompt } = buildCustomActionPrompts(decoded, new SkillRegistry());
    expect(systemPrompt).toContain('Do not pre-confirm it via `message_user`');
    expect(systemPrompt).toContain('when the user must choose an outcome');
    expect(systemPrompt).toContain('manage_submit_worktree');
    expect(systemPrompt).toContain('reuseExistingBranch: true');
    expect(systemPrompt).toContain('expectedHeadSha');
    expect(systemPrompt).toContain('Never use `cp` or `mv`');
    expect(systemPrompt).toContain('finalize_submit_cleanup');
    expect(systemPrompt).toContain('Before removing a submitted branch or its isolated worktree');
    expect(systemPrompt).toContain('never split shared files');
    expect(systemPrompt).toContain('Never recreate a deleted branch');
    expect(systemPrompt).toContain('wait for both merges before local cleanup');
    expect(systemPrompt).toContain('never by editing or staging the original checkout');
    expect(systemPrompt).toContain('Never promise that a pull will clear it');
    expect(systemPrompt).toContain('Do not pull, rebase or stash as a cleanup step');
    expect(systemPrompt).toContain('merge --ff-only <fastForwardRef>');
    expect(systemPrompt).toContain('branchDeleted');
    expect(systemPrompt).toContain('worktree add --detach');
    expect(systemPrompt).toContain('outputBackupDir');
    expect(systemPrompt).toContain('absolute path as a separate argument');
    expect(systemPrompt).not.toContain('Picket handles eligible fast-forwards');
    expect(systemPrompt).toContain('Write Git commit subjects & `- ` bullets in Chinese');
    expect(systemPrompt).toContain('record_action_checkpoint');
    expect(userPrompt).toContain('<previous_session_checkpoint>');
    expect(userPrompt).toContain('https://github.com/acme/demo/pull/101');
  });

  it('prioritizes the desktop promotion rule without rewriting synced skill text', async () => {
    const upstream = 'Complete with no extra confirmation or wait for merge.\nFor two named targets, continue with the two-stage guide after step 5.';
    const synced = new SkillRegistry({
      skills: [{ name: 'submit', description: 'Submit', files: ['SKILL.md', 'references/cleanup.md'] }],
    }, async () => upstream);
    for (const registry of [new SkillRegistry(), synced]) {
      for (const path of ['SKILL.md', 'references/cleanup.md']) {
        const { content } = await registry.readDoc('submit', path);
        const [priority] = content.split('\n\n');
        expect(priority).toContain('finalize_submit_cleanup');
        expect(priority).toContain('overrides');
        expect(priority).toContain('both merges');
        expect(priority).not.toContain('or wait for merge');
        expect(priority).not.toContain('continue with the two-stage guide after step 5');
        if (registry === synced) expect(content.endsWith(upstream)).toBe(true);
      }
    }
    const { systemPrompt } = buildCustomActionPrompts(chineseSubmit, synced);
    expect(systemPrompt).toContain('repository/branches/');
    expect(systemPrompt).toContain('protected_branches');
  });

  it('executes scoped work without mode switches or duplicate confirmations', () => {
    const { systemPrompt, userPrompt } = buildCustomActionPrompts({
      ...chineseSubmit, actionPrompt: 'Review the draft, fix the approved link, then submit it.',
      extraPrompt: 'Use release then qa.',
    }, new SkillRegistry());
    expect(systemPrompt).toContain('within the authorized scope');
    expect(systemPrompt).toContain('Do not ask again for a settled choice');
    expect(systemPrompt).toContain('authorized edits to selected files');
    expect(systemPrompt).toContain('submitPromote');
    expect(userPrompt).toContain('Review the draft, fix the approved link, then submit it.');
    expect(userPrompt).toContain('Use release then qa.');
  });

  it('loads the bundled branch naming rule when previewing a Chinese submit', async () => {
    let guidance = '';
    const srv = await startMockOpenAiServer((body, callIndex) => {
      if (callIndex === 1) {
        return {
          toolCalls: [
            { id: 'submit-doc', name: 'read_skill_doc', arguments: { skill: 'submit' } },
            { id: 'preview-doc', name: 'read_skill_doc', arguments: { skill: 'submit', path: 'references/preview.md' } },
            { id: 'issue-doc', name: 'read_skill_doc', arguments: { skill: 'create-issues' } },
          ],
        };
      }
      const messages = body.messages as Array<{ role: string; content: string }>;
      guidance = messages.filter((message) => message.role === 'tool')
        .map((message) => message.content).join(' ').replace(/\s+/g, ' ');
      return { text: JSON.stringify({ summary: 'Preview only.', links: [] }) };
    });
    closers.push(srv.close);

    const events: ProbeEvent[] = [];
    await createTaskRunner({
      ...chineseSubmit,
      requestId: 'req-submit-preview',
      model: { ...chineseSubmit.model, baseUrl: srv.url },
      actionLabel: 'Preview submit',
      actionPrompt: 'Preview submit -ch to v1.9.0 without submitting.',
    }, (event) => events.push(event)).run();

    expect(guidance).toContain('skill://create-issues/SKILL.md');
    expect(guidance).toContain('The whole workflow stays read-only');
    expect(guidance).toContain('use a short English description of the issue when generating a branch name, including in previews and with `-ch`.');
    expect(guidance).toContain('Treat existing pinyin branch names as legacy.');
    expect(guidance).toContain('GitLab branches must start with `<IID>-` and contain no `/`');
    expect(events.some((event) => event.type === 'toolCall')).toBe(false);
    expect(events.find((event) => event.type === 'customActionCompleted')).toMatchObject({ summary: 'Preview only.' });
  });

  it('executes a full submit two-stage promotion workflow tool loop end-to-end', async () => {
    const srv = await startMockOpenAiServer((body, callIndex) => {
      switch (callIndex) {
        case 1:
          return {
            toolCalls: [
              { id: 'c1', name: 'read_skill_doc', arguments: { skill: 'submit', path: 'SKILL.md' } },
              { id: 'c2', name: 'read_skill_doc', arguments: { skill: 'submit', path: 'references/merge-chain.md' } },
              { id: 'c3', name: 'check_cli_env', arguments: {} },
            ],
          };
        case 2:
          return {
            toolCalls: [{
              id: 'c4',
              name: 'manage_submit_worktree',
              arguments: {
                op: 'create',
                groupId: 'group-1',
                title: 'Auth bug fix',
                branch: 'fix/issue-42-auth',
                baseRef: 'origin/v1.9.0',
                fileIds: ['f-auth'],
              },
            }],
          };
        case 3:
          return {
            toolCalls: [{
              id: 'c5',
              name: 'manage_submit_worktree',
              arguments: {
                op: 'commit',
                groupId: 'group-1',
                message: 'fix(auth): validate expired session tokens\n\n- reject expired bearer tokens before refresh',
                push: true,
                remote: 'origin',
              },
            }],
          };
        case 4:
          return {
            toolCalls: [{
              id: 'c6',
              name: 'run_platform_cli',
              arguments: {
                cli: 'gh',
                args: ['issue', 'create', '--title', 'Fix expired token refresh'],
                bodyText: '## Problem\nExpired tokens were accepted.',
                bodyFlag: '--body-file',
              },
            }],
          };
        case 5:
          return {
            toolCalls: [{
              id: 'c7',
              name: 'run_platform_cli',
              arguments: {
                cli: 'gh',
                args: ['pr', 'create', '--base', 'v1.9.0', '--head', 'fix/issue-42-auth', '--title', 'fix(auth): validate expired session tokens'],
                bodyText: 'Fixes #42',
                bodyFlag: '--body-file',
              },
            }],
          };
        case 6:
          return {
            toolCalls: [{
              id: 'c8',
              name: 'record_action_checkpoint',
              arguments: {
                workflowKind: 'submitPromote',
                firstTarget: 'v1.9.0',
                finalTarget: 'test',
                group: {
                  groupId: 'group-1',
                  issueUrl: 'https://github.com/acme/demo/issues/42',
                  issueNumber: '42',
                  branch: 'fix/issue-42-auth',
                  verifiedHeadSha: HEAD_SHA,
                  prUrl: 'https://github.com/acme/demo/pull/101',
                  prNumber: '101',
                  prState: 'open',
                },
              },
            }],
          };
        case 7:
          return {
            toolCalls: [
              {
                id: 'c11',
                name: 'run_platform_cli',
                arguments: {
                  cli: 'gh',
                  args: ['pr', 'merge', '101', '--squash', '--match-head-commit', HEAD_SHA],
                },
              },
              {
                id: 'c12',
                name: 'run_platform_cli',
                arguments: {
                  cli: 'gh',
                  args: ['pr', 'merge', '102', '--merge', '--match-head-commit', PROMO_SHA],
                },
              },
              {
                id: 'c13',
                name: 'run_platform_cli',
                arguments: {
                  cli: 'gh',
                  args: ['issue', 'close', '42'],
                },
              },
            ],
          };
        case 8:
          return {
            toolCalls: [{
              id: 'c14',
              name: 'record_action_checkpoint',
              arguments: {
                group: { groupId: 'group-1', prState: 'merged', issueClosed: true },
                promotion: {
                  sourceBranch: 'v1.9.0',
                  targetBranch: 'test',
                  prState: 'merged',
                  verifiedHeadSha: PROMO_SHA,
                },
              },
            }],
          };
        case 9:
          return {
            toolCalls: [{ id: 'c15', name: 'finalize_submit_cleanup', arguments: {} }],
          };
        case 10:
          return {
            toolCalls: [{
              id: 'c16',
              name: 'manage_submit_worktree',
              arguments: {
                op: 'remove',
                groupId: 'group-1',
                expectedHeadSha: HEAD_SHA,
                deleteLocalBranch: true,
              },
            }],
          };
        case 11:
          if (!JSON.stringify(body.messages).includes('local branch still present')) return { text: 'Missing branch outcome' };
          return { toolCalls: [{ id: 'inspect', name: 'run_git', arguments: { args: ['status', '--short', '--branch'] } }] };
        case 12:
          return { toolCalls: [{ id: 'advance', name: 'run_git', arguments: { args: ['merge', '--ff-only', 'refs/remotes/origin/v1.9.0'] } }] };
        case 13:
          return { toolCalls: [{ id: 'delete', name: 'run_git', arguments: { args: ['branch', '-d', 'fix/issue-42-auth'] } }] };
        default:
          return {
            text: JSON.stringify({
              summary: 'Submitted group-1 to v1.9.0 and promoted to test; closed #42 and cleaned verified temporary worktree.',
              links: [
                { label: 'Issue #42', url: 'https://github.com/acme/demo/issues/42' },
                { label: 'PR #101', url: 'https://github.com/acme/demo/pull/101' },
                { label: 'PR #102 (v1.9.0 -> test)', url: 'https://github.com/acme/demo/pull/102' },
              ],
            }),
          };
      }
    });
    closers.push(srv.close);

    const events: ProbeEvent[] = [];
    const hostTools: Array<{ name: string; args: Record<string, unknown> }> = [];
    let runner!: ReturnType<typeof createTaskRunner>;
    runner = createTaskRunner(
      {
        type: 'runCustomAction',
        requestId: 'req-phase3-submit',
        context: { repositoryId: 'r1', worktreeId: 'w1', sessionId: 's1', scopeVersion: 'v1' },
        model: {
          provider: 'openai',
          apiFormat: 'openai-completions',
          modelId: 'mock-model',
          baseUrl: srv.url,
          apiKey: 'sk-mock',
        },
        branch: 'v1.9.0',
        detached: false,
        remoteBranches: ['origin/main', 'origin/v1.9.0', 'origin/test'],
        actionLabel: 'Submit -> v1.9.0 -> test',
        actionPrompt: 'submit -ch to v1.9.0 then test',
        extraPrompt: '',
        selectedFiles: [{
          fileId: 'f-auth',
          path: 'src/auth.ts',
          status: 'M',
          rangeKind: 'unstaged',
          added: 4,
          removed: 1,
          patch: '@@ -1 +1 @@\n-old\n+new',
        }],
        unselectedPaths: ['src/unselected.ts'],
        localKeepPaths: ['.env.local'],
        locale: 'en',
        commitLanguage: 'zh',
      },
      (event) => {
        events.push(event);
        if (event.type === 'toolCall') {
          hostTools.push({ name: event.toolName, args: event.args });
          queueMicrotask(() => {
            runner.deliverToolResult?.({
              type: 'toolResult',
              requestId: event.requestId,
              callId: event.callId,
              ok: true,
              content: JSON.stringify(event.toolName === 'finalize_submit_cleanup'
                ? { available: true, fastForwardRef: 'refs/remotes/origin/v1.9.0', remote: 'attempted', remoteResults: [{ deleted: true }] }
                : event.toolName === 'manage_submit_worktree' && event.args.op === 'remove'
                  ? { removed: true, branchDeleted: false, branchNote: 'local branch still present' }
                  : { ok: true, oid: HEAD_SHA }),
            });
          });
        }
      },
    );

    await runner.run();
    const names = hostTools.map((t) => t.name);
    expect(names).toEqual([
      'check_cli_env',
      'manage_submit_worktree',
      'manage_submit_worktree',
      'run_platform_cli',
      'run_platform_cli',
      'record_action_checkpoint',
      'run_platform_cli',
      'run_platform_cli',
      'run_platform_cli',
      'record_action_checkpoint',
      'finalize_submit_cleanup',
      'manage_submit_worktree',
      'run_git', 'run_git', 'run_git',
    ]);
    expect(hostTools.slice(-3).map((tool) => tool.args.args)).toEqual([
      ['status', '--short', '--branch'], ['merge', '--ff-only', 'refs/remotes/origin/v1.9.0'], ['branch', '-d', 'fix/issue-42-auth'],
    ]);
    expect(hostTools[1].args).toMatchObject({ op: 'create', groupId: 'group-1', fileIds: ['f-auth'] });
    expect(hostTools[9].args).toMatchObject({ group: { issueClosed: true }, promotion: { prState: 'merged' } });
    expect(hostTools[11].args).toMatchObject({ op: 'remove', groupId: 'group-1', deleteLocalBranch: true });

    const done = events.find((e) => e.type === 'customActionCompleted');
    expect(done).toMatchObject({
      type: 'customActionCompleted',
      links: [
        { label: 'Issue #42', url: 'https://github.com/acme/demo/issues/42' },
        { label: 'PR #101', url: 'https://github.com/acme/demo/pull/101' },
        { label: 'PR #102 (v1.9.0 -> test)', url: 'https://github.com/acme/demo/pull/102' },
      ],
    });
  });

  it.each([true, false])('obeys a transfer decision and only resumes an approved group (authorized: %s)', async (approved) => {
    const path = 'src/config.ts';
    const create = { op: 'create', groupId: 'g', branch: 'topic', baseRef: 'origin/main', fileIds: ['@1'] };
    const resolution = { conflictId: 'transfer-71', path, blocks: ['combined\n', ''] };
    const steps = [
      { name: 'manage_submit_worktree', arguments: create },
      { name: 'read_conflict_file', arguments: { path, section: 'conflicted' } },
      { name: 'write_conflict_resolution', arguments: resolution },
      { name: 'manage_submit_worktree', arguments: { op: 'commit', groupId: 'g', message: 'fix: preserve settings' } },
    ];
    let turns = 0;
    const srv = await startMockOpenAiServer((_, index) => {
      turns += 1;
      const step = steps[index - 1];
      return step ? { toolCalls: [{ id: `step-${index}`, ...step }] } : { text: '{"summary":"Verified","links":[]}' };
    });
    closers.push(srv.close);
    const calls: unknown[] = [];
    const runner = createTaskRunner({ ...chineseSubmit, model: { ...chineseSubmit.model, baseUrl: srv.url } }, (event) => {
      if (event.type !== 'toolCall') return;
      calls.push({ name: event.toolName, arguments: event.args });
      const outputs = [
        JSON.stringify({ status: 'awaitingResolution', conflictId: resolution.conflictId, files: [{ path, blockStartLines: [2, 20] }] }),
        '2: <<<<<<< target', '{"worktreePath":"isolated","groupId":"g"}', '{"oid":"abc"}',
      ];
      queueMicrotask(() => runner.deliverToolResult?.({
        type: 'toolResult', requestId: event.requestId, callId: event.callId,
        ok: approved, isError: !approved, content: approved ? outputs[calls.length - 1] : 'Paused',
        ...(!approved ? { details: { stopAgent: true } } : {}),
      }));
    });
    await runner.run();
    expect(calls).toEqual(approved ? steps : steps.slice(0, 1));
    expect(turns).toBe(approved ? 5 : 1);
  });

  it('reconciles a resumed session on a clean checkout using previousCheckpoint without duplicating resources', async () => {
    let sawCheckpointInPrompt = false;
    const srv = await startMockOpenAiServer((body, callIndex) => {
      if (callIndex === 1) {
        const serialized = JSON.stringify(body);
        sawCheckpointInPrompt = serialized.includes('<previous_session_checkpoint>')
          && serialized.includes('https://github.com/acme/demo/pull/101');
        return {
          toolCalls: [
            { id: 'r1', name: 'manage_submit_worktree', arguments: { op: 'list' } },
            { id: 'r2', name: 'run_platform_cli', arguments: { cli: 'gh', args: ['pr', 'view', '101', '--json', 'state,headRefOid'] } },
          ],
        };
      }
      return {
        text: JSON.stringify({
          summary: 'Reconciled PR #101 from checkpoint and verified live remote state without duplicating Issues or PRs.',
          links: [{ label: 'PR #101', url: 'https://github.com/acme/demo/pull/101' }],
        }),
      };
    });
    closers.push(srv.close);

    const events: ProbeEvent[] = [];
    const seenTools: string[] = [];
    let runner!: ReturnType<typeof createTaskRunner>;
    runner = createTaskRunner(
      {
        type: 'runCustomAction',
        requestId: 'req-phase3-resume',
        context: { repositoryId: 'r1', worktreeId: 'w1', sessionId: 's1', scopeVersion: 'v1' },
        model: {
          provider: 'openai',
          apiFormat: 'openai-completions',
          modelId: 'mock-model',
          baseUrl: srv.url,
          apiKey: 'sk-mock',
        },
        branch: 'main',
        detached: false,
        remoteBranches: ['origin/main', 'origin/v1.9.0'],
        actionLabel: 'Submit to v1.9.0',
        actionPrompt: 'submit -ch to v1.9.0 then merge',
        extraPrompt: '',
        selectedFiles: [],
        unselectedPaths: [],
        localKeepPaths: [],
        locale: 'en',
        commitLanguage: 'zh',
        previousCheckpoint: 'Previous runId=run-crashed status=interrupted\n  - group=group-1 pr=Some("https://github.com/acme/demo/pull/101")',
      },
      (event) => {
        events.push(event);
        if (event.type === 'toolCall') {
          seenTools.push(event.toolName);
          queueMicrotask(() => {
            runner.deliverToolResult?.({
              type: 'toolResult',
              requestId: event.requestId,
              callId: event.callId,
              ok: true,
              content: '{"state":"MERGED"}',
            });
          });
        }
      },
    );

    await runner.run();
    expect(sawCheckpointInPrompt).toBe(true);
    expect(seenTools).toEqual(['manage_submit_worktree', 'run_platform_cli']);
    expect(events.find((e) => e.type === 'customActionCompleted')).toBeDefined();
  });
});
