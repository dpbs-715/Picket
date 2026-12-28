import { describe, expect, it } from 'vitest';
import tools from '../../shared/fixtures/pi-tools.json';
import wire from '../../shared/fixtures/pi-wire.json';
import { PI_RUNTIME } from '../../shared/generated/PiRuntime';
import { decodeCommand, type PiToolName, type ProbeEvent } from '../../shared/pi-protocol';
import { SkillRegistry } from '../src/skills';
import { buildCPushModePrompts } from '../src/tasks/custom-actions';
import { resolveAgentExecutionProfile, type AgentExecutionProfileId } from '../src/tasks/profiles';
import { ToolBridge } from '../src/tools';

const envelope = { requestId: wire.command.requestId, context: wire.command.context };
const profiles = Object.keys(tools.profiles) as AgentExecutionProfileId[];

describe('Rust and Pi wire contract', () => {
  it('decodes the Rust command and only settles the matching request and call once', async () => {
    const request = decodeCommand(JSON.stringify(wire.command));
    const reply = decodeCommand(JSON.stringify(wire.result));
    expect(request).toEqual(wire.command);
    expect(reply).toEqual(wire.result);
    if (reply.type !== 'toolResult') throw new Error('Expected tool result');
    const calls: ProbeEvent[] = [];
    const bridge = new ToolBridge(envelope, (event) => calls.push(event));
    const commit = resolveAgentExecutionProfile('cpush').buildTools(bridge, new SkillRegistry())
      .find((tool) => tool.name === 'commit_exact_scope')!;
    const pending = commit.execute('model-call', wire.call.args);
    expect(calls).toEqual([wire.call]);
    expect(bridge.deliverToolResult({ ...reply, requestId: 'stale' })).toBe(false);
    expect(bridge.deliverToolResult({ ...reply, callId: 'tc-2' })).toBe(false);
    expect(bridge.getSettledOutcome()).toBeUndefined();
    expect(bridge.deliverToolResult(reply)).toBe(true);
    expect(bridge.deliverToolResult(reply)).toBe(false);
    expect(await pending).toMatchObject({ terminate: true, isError: false });
    expect(bridge.getSettledOutcome()).toMatchObject({ summary: 'Completed locally', links: [] });
  });

  it('keeps problem conversations separate from commit selection and push permission', () => {
    const problem = { ...wire.command, mode: 'assistance', actionLabel: 'Help', actionPrompt: 'Pull failed',
      extraPrompt: '', selectedFiles: [], pushAuthorized: false };
    expect(decodeCommand(JSON.stringify(problem))).toMatchObject({ mode: 'assistance', selectedFiles: [] });
    for (const patch of [{ pushAuthorized: true }, { selectedFiles: wire.command.selectedFiles }, { actionPrompt: '' }]) {
      expect(() => decodeCommand(JSON.stringify({ ...problem, ...patch }))).toThrow();
    }
  });

  it('keeps runtime validation of the host scope, command and tool reply', () => {
    for (const invalid of [
      { ...wire.command, context: { ...wire.command.context, scopeVersion: '' } },
      { ...wire.command, mode: 'pullRebase' },
      { ...wire.command, model: { ...wire.command.model, temperature: '1' } },
      { ...wire.command, model: { ...wire.command.model, temperature: 2.1 } },
      { ...wire.command, selectedFiles: [] },
      { ...wire.command, pushAuthorized: 'true' },
      { ...wire.result, callId: '' },
      { ...wire.result, ok: 1 },
    ]) expect(() => decodeCommand(JSON.stringify(invalid))).toThrow();
  });

  it('uses the exact reviewed host sets without exposing transport-only skill reads to the model', async () => {
    expect(PI_RUNTIME.tools).toEqual(tools.profiles);
    const calls: Extract<ProbeEvent, { type: 'toolCall' }>[] = [];
    const bridge = new ToolBridge(envelope, (event) => {
      if (event.type !== 'toolCall') return;
      calls.push(event);
      bridge.deliverToolResult({ type: 'toolResult', requestId: event.requestId, callId: event.callId, ok: true, content: 'ok' });
    });
    const registry = new SkillRegistry(wire.command.skillOverrides, async (skill, path) =>
      (await bridge.invokeHostTool('read_skill_override_doc', { skill, path })).content);
    const command = decodeCommand(JSON.stringify(wire.command));
    if (command.type !== 'runCustomAction') throw new Error('Expected C-Push');
    await buildCPushModePrompts(command, registry);
    expect(calls).toMatchObject([{ toolName: 'read_skill_override_doc', args: tools.args.read_skill_override_doc }]);
    const exercised = new Set<PiToolName>();
    for (const profile of profiles) {
      const registered = resolveAgentExecutionProfile(profile).buildTools(bridge, registry);
      const expected = tools.profiles[profile].flatMap((name) => {
        if (name === 'read_skill_override_doc') return profile === 'cpush' ? [] : ['read_skill_doc'];
        if (name === 'run_project_shell' && process.platform !== 'darwin') return [];
        return [name];
      });
      expect(registered.map((tool) => tool.name), profile).toEqual(expected);
      for (const tool of registered) {
        const name = (tool.name === 'read_skill_doc' ? 'read_skill_override_doc' : tool.name) as PiToolName;
        const transfer = profile === 'customAction' && name === 'write_conflict_resolution';
        const args = transfer ? tools.transferResolution : tools.args[name];
        if (name === 'write_conflict_resolution') {
          expect(tool.parameters.required).toEqual(transfer ? ['path', 'conflictId', 'blocks'] : ['path', 'content']);
          expect(tool.parameters.properties).not.toHaveProperty(transfer ? 'content' : 'blocks');
        }
        if (name === 'run_git' && (profile === 'generateAction' || profile === 'assistance')) expect(tool.parameters.properties).not.toHaveProperty('worktreePath');
        if (name === 'sync_and_push' && profile === 'assistance') {
          expect(tool.parameters.properties.mode.enum).toEqual(['pullRebase']);
          expect(tool.parameters.properties).not.toHaveProperty('setUpstreamRemote');
          await expect(tool.execute('model-call', { mode: 'push' })).rejects.toThrow();
        }
        if (name === 'commit_exact_scope' && profile === 'cpush') expect(tool.parameters.properties).not.toHaveProperty('editedPaths');
        const before = calls.length;
        await tool.execute('model-call', structuredClone(args));
        expect(calls.slice(before), `${profile}/${name}`).toMatchObject([{ toolName: name, args }]);
        expect(calls[before].args).toEqual(args);
        exercised.add(name);
      }
    }
    expect([...exercised].sort()).toEqual(Object.keys(tools.args).filter((name) =>
      name !== 'run_project_shell' || process.platform === 'darwin').sort());
  });
});
