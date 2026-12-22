import { beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  Channel: class {
    onmessage?: (event: unknown) => void;
  },
}));

import { desktopServices } from './workbench';
import { executeCommand } from '../features/workbench/services';
import {
  decodeModelMutateReply,
  decodeModelSaveReply,
  decodeModelTestReply,
  decodeProviderRevealKeyReply,
  decodeProviderSaveReply,
  decodeSavedModelConfiguration,
  MODEL_PROTOCOL_VERSION,
} from '../../shared/model-protocol';
import { decodeWorkbenchRestoreReply } from '../../shared/workbench-persistence-protocol';
import { emptyWorkbench, workbenchReducer } from '../features/workbench/state/workbench';

describe('M3 desktop model protocol, provider connections, and security boundaries', () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it('decodes optional model temperatures without losing zero or accepting invalid values', () => {
    const model = { id: 'm1', connectionId: 'c1', name: 'Local', provider: 'ollama', modelId: 'local' };
    for (const temperature of [null, undefined]) {
      expect(decodeSavedModelConfiguration({ ...model, temperature })).toStrictEqual(model);
    }
    for (const temperature of [0, 0.25, 1, 2]) {
      expect(decodeSavedModelConfiguration({ ...model, temperature })).toStrictEqual({ ...model, temperature });
    }
    for (const temperature of [-0.1, 2.1, NaN, Infinity, '0', false]) {
      expect(() => decodeSavedModelConfiguration({ ...model, temperature })).toThrow();
    }
  });

  it('rejects any provider, model, or restore reply that leaks apiKey or credentialRef', () => {
    expect(() => decodeModelSaveReply({
      protocolVersion: MODEL_PROTOCOL_VERSION,
      activeModelId: 'm1',
      connections: [{ id: 'c1', name: 'Anthropic', provider: 'anthropic', keyHint: 'sk-a…1111' }],
      model: { id: 'm1', connectionId: 'c1', name: 'Claude', provider: 'anthropic', modelId: 'claude', apiKey: 'sk-leak' },
      models: [{ id: 'm1', connectionId: 'c1', name: 'Claude', provider: 'anthropic', modelId: 'claude' }],
    })).toThrow();
    expect(() => decodeModelMutateReply({
      protocolVersion: MODEL_PROTOCOL_VERSION,
      activeModelId: 'm1',
      connections: [{ id: 'c1', name: 'Anthropic', provider: 'anthropic', credentialRef: 'cred-1' }],
      models: [{ id: 'm1', connectionId: 'c1', name: 'Claude', provider: 'anthropic', modelId: 'claude' }],
    })).toThrow();
    expect(() => decodeWorkbenchRestoreReply({
      protocolVersion: 2,
      editor: 'idea',
      activeWorktreeId: null,
      emptyPrompt: '',
      worktrees: [],
      snapshots: [],
      warning: null,
      connections: [{ id: 'c1', name: 'OpenAI', provider: 'openai', apiKey: 'sk-leak' }],
      models: [{ id: 'm1', connectionId: 'c1', name: 'GPT', provider: 'openai', modelId: 'gpt-4.1' }],
      activeModelId: 'm1',
    })).toThrow();
    expect(() => decodeProviderRevealKeyReply({
      protocolVersion: MODEL_PROTOCOL_VERSION,
      connectionId: 'c1',
      outcome: 'cancelled',
      message: 'Cancelled',
      apiKey: 'fake-leak-on-cancel',
    })).toThrow();
    expect(() => decodeProviderRevealKeyReply({
      protocolVersion: MODEL_PROTOCOL_VERSION,
      connectionId: 'c1',
      outcome: 'authenticated',
      apiKey: 'fake-revealed-key-0001',
      keyHint: 'fake…0001',
      credentialRef: 'cred-leak',
    })).toThrow();
    expect(decodeProviderRevealKeyReply({
      protocolVersion: MODEL_PROTOCOL_VERSION,
      connectionId: 'c1',
      outcome: 'authenticated',
      apiKey: 'fake-revealed-key-0001',
      keyHint: 'fake…0001',
    })).toEqual({
      protocolVersion: MODEL_PROTOCOL_VERSION,
      connectionId: 'c1',
      outcome: 'authenticated',
      apiKey: 'fake-revealed-key-0001',
      keyHint: 'fake…0001',
    });
    expect(decodeProviderSaveReply({
      protocolVersion: MODEL_PROTOCOL_VERSION,
      activeModelId: 'm1',
      connection: { id: 'c1', name: 'Company Gateway', provider: 'custom', baseUrl: 'https://gw.example.com/v1', keyHint: 'fake…0001' },
      model: { id: 'm1', connectionId: 'c1', name: 'Fast Model', provider: 'custom', modelId: 'team-fast', baseUrl: 'https://gw.example.com/v1' },
      connections: [{ id: 'c1', name: 'Company Gateway', provider: 'custom', baseUrl: 'https://gw.example.com/v1', keyHint: 'fake…0001' }],
      models: [
        { id: 'm1', connectionId: 'c1', name: 'Fast Model', provider: 'custom', modelId: 'team-fast', baseUrl: 'https://gw.example.com/v1' },
        { id: 'm2', connectionId: 'c1', name: 'Review Model', provider: 'custom', modelId: 'team-review', baseUrl: 'https://gw.example.com/v1' },
      ],
    }).models).toHaveLength(2);
  });

  it('strictly verifies request identity, prompt/locale/commitLanguage forwarding, and scope tokens', async () => {
    invokeMock.mockResolvedValueOnce({
      protocolVersion: MODEL_PROTOCOL_VERSION,
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-20250514',
      summary: 'Connected: Anthropic · claude-sonnet-4-20250514 (85 ms)',
      latencyMs: 85,
    });
    const testSummary = await desktopServices.models.testModel({
      kind: 'newConnection',
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-20250514',
      baseUrl: '',
      apiKey: 'sk-ant-1',
      locale: 'en',
    });
    expect(testSummary).toContain('Connected');

    // Mismatched provider on testModel is rejected:
    invokeMock.mockResolvedValueOnce({
      protocolVersion: MODEL_PROTOCOL_VERSION,
      provider: 'openai',
      modelId: 'claude-sonnet-4-20250514',
      summary: 'wrong',
      latencyMs: 10,
    });
    await expect(desktopServices.models.testModel({
      kind: 'newConnection',
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-20250514',
      baseUrl: '',
      apiKey: 'sk-ant-1',
    })).rejects.toThrow('match');

    // Missing per-file commitTokens on cPush is rejected before IPC:
    const target = { repositoryId: 'r1', worktreeId: 'w1', sessionId: 's1', scopeVersion: 'v1' };
    await expect(executeCommand(desktopServices, {
      kind: 'startAction',
      profile: 'cpush',
      requestId: 'cpush-no-token',
      target,
      fileIds: ['f1'],
      modelId: 'm1',
      extraPrompt: 'split lockfile',
    })).rejects.toThrow('scope tokens');
    expect(invokeMock).toHaveBeenCalledTimes(2);

    // Valid cPush round-trip verifies target, modelId, prompt, locale, and commitLanguage:
    invokeMock.mockResolvedValueOnce({
      protocolVersion: 2,
      kind: 'action',
      requestId: 'cpush-ok',
      session: {
        runId: 'cpush-ok',
        repositoryId: 'r1',
        worktreeId: 'w1',
        sessionId: 's1',
        actionId: 'builtin:cpush',
        actionLabel: 'C-Push',
        profile: 'cpush',
        frozenScopeVersion: 'v1',
        modelId: 'm1',
        frozenFileIds: ['f1'],
        committedFileIds: ['f1'],
        skippedFileIds: [],
        status: 'done',
        summary: '',
        message: null,
        timeline: [],
        qaLog: [],
        commits: [],
        links: [],
        canRetryRemaining: false,
      },
    });
    const cPushReply = await executeCommand(desktopServices, {
      kind: 'startAction',
      profile: 'cpush',
      requestId: 'cpush-ok',
      target,
      fileIds: ['f1'],
      selections: [{ fileId: 'f1', commitToken: 'tok-1' }],
      modelId: 'm1',
      extraPrompt: 'write detailed bullets',
      locale: 'en',
      commitLanguage: 'zh',
    });
    expect(cPushReply).toMatchObject({
      kind: 'action',
      requestId: 'cpush-ok',
    });
    expect(invokeMock.mock.calls[2][1]).toMatchObject({
      request: { profile: 'cpush', extraPrompt: 'write detailed bullets', locale: 'en', commitLanguage: 'zh' },
    });

    expect(decodeModelTestReply({
      protocolVersion: MODEL_PROTOCOL_VERSION,
      provider: 'ollama',
      modelId: 'qwen2.5-coder:14b',
      summary: 'ok',
      latencyMs: 5,
    }).provider).toBe('ollama');
  });

  it('restores saved connections, models, and activeModelId on startup hydration', () => {
    const restored = decodeWorkbenchRestoreReply({
      protocolVersion: 2,
      editor: 'idea',
      activeWorktreeId: null,
      emptyPrompt: '',
      worktrees: [],
      snapshots: [],
      warning: null,
      connections: [{ id: 'conn-1', name: 'Anthropic', provider: 'anthropic', keyHint: 'sk-a…9999' }],
      models: [{ id: 'm-claude', connectionId: 'conn-1', name: 'Claude Sonnet 4', provider: 'anthropic', modelId: 'claude-sonnet-4-20250514' }],
      activeModelId: 'm-claude',
    });
    const hydrated = workbenchReducer(emptyWorkbench(), { type: 'workbenchHydrated', restored });
    expect(hydrated.connections).toHaveLength(1);
    expect(hydrated.models).toHaveLength(1);
    expect(hydrated.activeModelId).toBe('m-claude');
  });
});
