import { describe, expect, it } from 'vitest';
import type { ProbeEvent } from '../../shared/pi-protocol';
import { SkillRegistry } from '../src/skills';
import { resolveAgentExecutionProfile } from '../src/tasks/profiles';
import { createEditRepoFileTool, createMessageUserTool, createRunRepoCommandTool, createSearchRepoTool, createWriteRepoFileTool, ToolBridge } from '../src/tools';

function recordingBridge() {
  const calls: Extract<ProbeEvent, { type: 'toolCall' }>[] = [];
  const bridge = new ToolBridge({
    requestId: 'project-tools',
    context: { repositoryId: 'repo', worktreeId: 'worktree', sessionId: 'session', scopeVersion: 'scope' },
  }, (event) => {
    if (event.type !== 'toolCall') return;
    calls.push(event);
    bridge.deliverToolResult({ type: 'toolResult', requestId: event.requestId, callId: event.callId, ok: true, content: '{}' });
  });
  return { bridge, calls };
}

describe('Project tool arguments and profiles', () => {
  it('lets the model locate file names or search project text through the same bridge tool', async () => {
    const { bridge, calls } = recordingBridge();
    const tool = createSearchRepoTool(bridge);
    expect(await tool.execute('locate', { mode: 'files', glob: '**/*{test,spec}*.ts' })).not.toMatchObject({ isError: true });
    await tool.execute('search', { query: 'example', glob: '!legacy/**', output: 'paths', maxResults: 4 });
    expect(calls.map(({ toolName, args }) => ({ toolName, args }))).toEqual([
      { toolName: 'search_repo', args: { mode: 'files', glob: '**/*{test,spec}*.ts' } },
      { toolName: 'search_repo', args: { mode: 'content', query: 'example', glob: '!legacy/**', output: 'paths', maxResults: 4 } },
    ]);
  });

  it('nudges varied inline probes once per action without blocking checks or changing command arguments', async () => {
    const { bridge, calls } = recordingBridge();
    const tool = createRunRepoCommandTool(bridge);
    expect(tool.parameters.properties.purpose.enum).toContain('simulate');
    const first = { command: 'node', args: ['-e', 'console.log(1)'], purpose: 'simulate' };
    await tool.execute('first', first);
    await tool.execute('project-test', { command: 'node', args: ['--test'] });
    const second = await tool.execute('second', { command: 'node', args: ['--eval=console.log(2)'], purpose: 'unsuitable prose' });
    expect(second.content).toHaveLength(1);
    const third = await tool.execute('third', { command: 'node', args: ['--input-type=module', '-e', 'console.log(3)'] });
    expect(third.isError).toBe(false);
    expect(third.content).toMatchObject([{ text: '{}' }, { text: expect.stringContaining('batch') }]);
    expect((await tool.execute('fourth', first)).content).toHaveLength(1);
    expect(calls.map((call) => call.args)).toEqual([
      first, { command: 'node', args: ['--test'] }, { command: 'node', args: ['--eval=console.log(2)'] },
      { command: 'node', args: ['--input-type=module', '-e', 'console.log(3)'] }, first,
    ]);
    const fresh = createRunRepoCommandTool(recordingBridge().bridge);
    await fresh.execute('script', { command: 'node', args: ['scripts/test.mjs', '-e'] });
    await fresh.execute('first', first);
    expect((await fresh.execute('second', first)).content).toHaveLength(1);
    expect((await fresh.execute('third', first)).content).toHaveLength(2);
  });

  it('distinguishes finding severities from the card error tone in the model schema', () => {
    const { bridge } = recordingBridge();
    const { parameters } = createMessageUserTool(bridge);
    expect(parameters.properties.tone.enum).toContain('error');
    const item = parameters.properties.blocks.items.properties.items.items;
    expect(item.properties.severity.enum).toEqual(['high', 'medium', 'low', 'info']);
    expect(item.required ?? []).not.toContain('severity');
  });

  it('keeps a single oldText edit compatible and forwards explicit report replacement separately', async () => {
    const { bridge, calls } = recordingBridge();
    const edit = createEditRepoFileTool(bridge);
    await edit.execute('single', { path: 'file.txt', oldText: 'a', newText: 'b' });
    const edits = [{ oldText: 'a', newText: 'b' }, { oldText: 'c', newText: 'd' }];
    await edit.execute('batch', { path: 'file.txt', edits });
    await createWriteRepoFileTool(bridge).execute('report', { path: 'reports/latest.txt', content: 'updated', replaceOutput: true });
    expect(calls.map(({ args }) => args)).toEqual([
      { path: 'file.txt', oldText: 'a', newText: 'b' },
      { path: 'file.txt', edits },
      { path: 'reports/latest.txt', content: 'updated', replaceOutput: true },
    ]);
  });

  it('offers isolated shell only when running a macOS Custom Action, not when generating one', () => {
    const { bridge } = recordingBridge();
    const registry = new SkillRegistry();
    expect(resolveAgentExecutionProfile('customAction').buildTools(bridge, registry)
      .some((tool) => tool.name === 'run_project_shell')).toBe(process.platform === 'darwin');
    for (const profile of ['cpush', 'resolveConflict', 'generateAction', 'discoverRunCommands', 'testConnection'] as const) {
      expect(resolveAgentExecutionProfile(profile).buildTools(bridge, registry).map((tool) => tool.name))
        .not.toContain('run_project_shell');
    }
  });
});
