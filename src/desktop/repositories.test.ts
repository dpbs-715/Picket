import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { decodeActionCommandReply, type ActionCommandReply, type OpenActionLinkRequest } from '../../shared/custom-action-protocol';
import openActionLinkFixture from '../../shared/fixtures/open-action-link.json';
import repositoryMenuFixture from '../../shared/fixtures/repository-menu.json';
import type { OpenRepositoryInFinderRequest, RemoveRepositoryRequest } from '../../shared/generated';
import { decodeGitBranchReply } from '../../shared/git-branch-protocol';
import type { GitBranchReply } from '../../shared/git-branch-protocol';
import { decodeGitOpenFileReply } from '../../shared/ide-protocol';
import type { GitOpenFileReply } from '../../shared/ide-protocol';
import { decodeGitLocalKeepReply, decodeGitReadReply } from '../../shared/git-read-protocol';
import { decodeWorkbenchRestoreReply } from '../../shared/workbench-persistence-protocol';
import { repositoryReply } from '../features/workbench/testing/repository-fixture';
import { getMessages } from '../i18n/messages';
import { desktopServices } from './workbench';
import { executeCommand } from '../features/workbench/services';

beforeEach(() => { vi.stubGlobal('window', globalThis); });
afterEach(() => { clearMocks(); vi.unstubAllGlobals(); });
const target = { repositoryId: 'orders', worktreeId: 'pay-tree', sessionId: 'local-session', scopeVersion: 'scope-1' };

function branchReply(): GitBranchReply {
  const reply = repositoryReply('branch-1', 2);
  reply.snapshot!.worktrees[0].branch = 'feat/new';
  return { ...reply, snapshot: reply.snapshot!, kind: 'branch', target, action: 'switchBranch', outcome: 'completed' };
}

function actionReply(requestId: string): ActionCommandReply {
  const reply = repositoryReply(requestId, 2);
  return {
    protocolVersion: 2,
    kind: 'action',
    requestId,
    repositorySnapshot: reply.snapshot!,
    session: {
      runId: requestId,
      repositoryId: target.repositoryId,
      worktreeId: target.worktreeId,
      sessionId: target.sessionId,
      actionId: 'builtin:cpush',
      actionLabel: 'C-Push',
      profile: 'cpush',
      frozenScopeVersion: target.scopeVersion,
      modelId: 'm1',
      frozenFileIds: ['order'],
      committedFileIds: ['order'],
      skippedFileIds: [],
      status: 'done',
      summary: '1 commit pushed to origin/feat/pay',
      message: { id: `done-${requestId}`, kind: 'done', title: '1 commit pushed to origin/feat/pay', description: 'Completed' },
      timeline: [{ state: 'done', label: '1 commit pushed to origin/feat/pay' }],
      qaLog: [],
      commits: [{ oid: 'commit-oid-2', shortOid: 'commit-', title: 'feat: push commit', branch: 'feat/pay', fileIds: ['order'] }],
      links: [],
      canRetryRemaining: false,
    },
  };
}

describe('Desktop Git adapter and shared protocols', () => {
  it('openRepository sends only request identity and optional locale, never paths or shell strings', async () => {
    const observed: unknown[] = [];
    mockIPC((command, args) => { observed.push([command, args]); return repositoryReply(); });
    const result = await executeCommand(desktopServices, { kind: 'openRepository', requestId: 'open-1' });
    expect(result && 'snapshot' in result ? result.snapshot?.repository.id : undefined).toBe('orders');
    expect(observed).toEqual([['open_repository', { request: { requestId: 'open-1' } }]]);
  });

  it('creates through the native picker with only request identity and locale', async () => {
    const reply = repositoryReply('create-1');
    reply.snapshot!.worktrees[0].head = null;
    const invoke = vi.fn(() => reply);
    mockIPC(invoke);
    await expect(executeCommand(desktopServices, { kind: 'createLocalRepository', requestId: 'create-1', locale: 'zh' }))
      .resolves.toMatchObject({ snapshot: { worktrees: [{ head: null }, expect.anything()] } });
    expect(invoke).toHaveBeenCalledExactlyOnceWith('create_local_repository', { request: { requestId: 'create-1', locale: 'zh' } });
  });

  it('rejects a creation reply belonging to another request or a targeted operation', async () => {
    const create = { kind: 'createLocalRepository', requestId: 'create-1' } as const;
    mockIPC(() => repositoryReply('different-request'));
    await expect(executeCommand(desktopServices, create)).rejects.toThrow('identity mismatch');
    mockIPC(() => ({ ...repositoryReply('create-1'), target }));
    await expect(executeCommand(desktopServices, create)).rejects.toThrow('untargeted Git read');
  });

  it('binds a remote using an exact target and rejects a reply for another scope', async () => {
    const requestId = 'bind-first';
    const url = 'git@example.test:team/project.git';
    const gitMetadataId = 'checkout-id';
    const command = { kind: 'bindRepositoryRemote', requestId, url, target, gitMetadataId, locale: 'zh' } as const;
    const reply = { ...repositoryReply(requestId), target };
    reply.snapshot!.repository.hasRemotes = true;
    reply.snapshot!.worktrees[0].gitMetadataId = gitMetadataId;
    const invoke = vi.fn(() => reply);
    mockIPC(invoke);
    await expect(executeCommand(desktopServices, command)).resolves.toMatchObject(reply);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('bind_repository_remote', { request: { requestId, target, gitMetadataId, url, locale: 'zh' } });
    mockIPC(() => ({ ...reply, snapshot: null }));
    await expect(executeCommand(desktopServices, command)).resolves.toMatchObject({ target, snapshot: null });
    await expect(executeCommand(desktopServices, { kind: 'refresh', requestId, target })).rejects.toThrow('identity mismatch');
    mockIPC(() => ({ ...reply, target: { ...target, scopeVersion: 'wrong-scope' } }));
    await expect(executeCommand(desktopServices, command)).rejects.toThrow(getMessages('zh').desktop.gitReadReplyMismatch);
  });

  it('sends repository menu commands by identity, without accepting a Finder path from the WebView', async () => {
    const invoke = vi.fn();
    mockIPC(invoke);
    const openInFinder: OpenRepositoryInFinderRequest = { ...repositoryMenuFixture.openInFinder, locale: 'zh' };
    const remove: RemoveRepositoryRequest = { ...repositoryMenuFixture.remove, locale: 'zh' };
    await desktopServices.repositories.openRepositoryInFinder(openInFinder);
    await desktopServices.repositories.removeRepository(remove);
    expect(invoke.mock.calls).toEqual([
      ['open_repository_in_finder', { request: repositoryMenuFixture.openInFinder }],
      ['remove_repository', { request: repositoryMenuFixture.remove }],
    ]);
  });

  it('sends the originating action run and exact link selector to Rust', async () => {
    const request: OpenActionLinkRequest = { ...openActionLinkFixture, locale: 'en' };
    const invoke = vi.fn();
    mockIPC(invoke);
    await desktopServices.actions.openActionLink(request);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('open_action_link', { request: openActionLinkFixture });
  });

  it.each(['openRepository', 'createLocalRepository'] as const)('cancels the %s picker without fabricating a repository', async (kind) => {
    mockIPC(() => ({ protocolVersion: 1, requestId: 'cancel', snapshot: null }));
    expect(await executeCommand(desktopServices, { kind, requestId: 'cancel' })).toMatchObject({ snapshot: null });
  });

  it('refresh binds full target regardless of JSON property order', async () => {
    mockIPC((command, args) => {
      expect(command).toBe('refresh_repository');
      expect(args).toEqual({ request: { requestId: 'refresh', target, locale: 'zh' } });
      return {
        ...repositoryReply('refresh'),
        target: { scopeVersion: target.scopeVersion, sessionId: target.sessionId, worktreeId: target.worktreeId, repositoryId: target.repositoryId },
      };
    });
    await expect(executeCommand(desktopServices, { kind: 'refresh', requestId: 'refresh', target, locale: 'zh' })).resolves.toMatchObject({ requestId: 'refresh' });
  });

  it('keeps the typed not-initialized error from Rust instead of depending on prose', async () => {
    mockIPC(() => { throw { code: 'repoNotInitialized', category: 'repository', message: '未找到 Git 仓库。' }; });
    await expect(executeCommand(desktopServices, { kind: 'refresh', requestId: 'refresh', target, locale: 'zh' }))
      .rejects.toMatchObject({ name: 'DesktopCommandError', code: 'repoNotInitialized', category: 'repository', message: '未找到 Git 仓库。' });
  });

  it.each(['repositoryId', 'worktreeId', 'sessionId', 'scopeVersion'] as const)('rejects refresh reply with mismatched %s', async (key) => {
    mockIPC(() => ({ ...repositoryReply('refresh'), target: { ...target, [key]: 'wrong' } }));
    await expect(executeCommand(desktopServices, { kind: 'refresh', requestId: 'refresh', target })).rejects.toThrow('identity mismatch');
  });

  it('rejects wrong requestId and cross-repository snapshot', async () => {
    mockIPC(() => repositoryReply('wrong'));
    await expect(executeCommand(desktopServices, { kind: 'openRepository', requestId: 'open' })).rejects.toThrow('identity mismatch');
    mockIPC(() => ({ ...repositoryReply('refresh'), target: { ...target, repositoryId: 'other' } }));
    await expect(executeCommand(desktopServices, { kind: 'refresh', requestId: 'refresh', target: { ...target, repositoryId: 'other' } })).rejects.toThrow('identity mismatch');
  });

  it('switchBranch and checkoutRemoteBranch send full identity, action, and Rust branchToken', async () => {
    mockIPC((command, args) => {
      expect(command).toBe('change_repository_branch');
      expect(args).toEqual({ request: { requestId: 'branch-1', target, action: 'switchBranch', branch: 'feat/new', branchToken: 'rust-token' } });
      return branchReply();
    });
    await expect(executeCommand(desktopServices, { kind: 'switchBranch', requestId: 'branch-1', target, branch: 'feat/new', branchToken: 'rust-token' })).resolves.toMatchObject({ outcome: 'completed' });

    const jumped = branchReply();
    jumped.snapshot.activeWorktreeId = 'fix-tree';
    mockIPC(() => jumped);
    await expect(executeCommand(desktopServices, { kind: 'switchBranch', requestId: 'branch-1', target, branch: 'fix/npe', branchToken: 'rust-token' })).resolves.toMatchObject({
      outcome: 'completed',
      snapshot: { activeWorktreeId: 'fix-tree' },
    });

    const checkedOutRemote = branchReply();
    checkedOutRemote.action = 'checkoutRemoteBranch';
    checkedOutRemote.snapshot.worktrees[0].branch = 'feat/reconcile';
    mockIPC((command, args) => {
      expect(command).toBe('change_repository_branch');
      expect(args).toEqual({
        request: {
          requestId: 'branch-remote-1',
          target,
          action: 'checkoutRemoteBranch',
          branch: 'mirror/feat/reconcile',
          branchToken: 'rust-token',
        },
      });
      return { ...checkedOutRemote, requestId: 'branch-remote-1' };
    });
    await expect(executeCommand(desktopServices, {
      kind: 'checkoutRemoteBranch',
      requestId: 'branch-remote-1',
      target,
      branch: 'mirror/feat/reconcile',
      branchToken: 'rust-token',
    })).resolves.toMatchObject({
      action: 'checkoutRemoteBranch',
      outcome: 'completed',
    });

    const wrongRemoteResult = branchReply();
    wrongRemoteResult.action = 'checkoutRemoteBranch';
    wrongRemoteResult.snapshot.worktrees[0].branch = 'unrelated/branch';
    mockIPC(() => ({ ...wrongRemoteResult, requestId: 'branch-remote-bad' }));
    await expect(executeCommand(desktopServices, {
      kind: 'checkoutRemoteBranch',
      requestId: 'branch-remote-bad',
      target,
      branch: 'mirror/feat/reconcile',
      branchToken: 'rust-token',
    })).rejects.toThrow('identity mismatch');
  });

  it.each(['repositoryId', 'worktreeId', 'sessionId', 'scopeVersion'] as const)('branch reply rejects mismatched %s', async (key) => {
    mockIPC(() => ({ ...branchReply(), target: { ...target, [key]: 'wrong' } }));
    await expect(executeCommand(desktopServices, { kind: 'switchBranch', requestId: 'branch-1', target, branch: 'feat/new', branchToken: 'rust-token' })).rejects.toThrow('identity mismatch');
  });

  it.each(['request', 'branch', 'occupiedWrongBranch', 'repository'] as const)('branch reply rejects wrong %s', async (field) => {
    const reply = branchReply();
    if (field === 'request') reply.requestId = 'wrong';
    if (field === 'branch') reply.snapshot.worktrees[0].branch = 'other';
    if (field === 'occupiedWrongBranch') reply.snapshot.activeWorktreeId = 'fix-tree';
    if (field === 'repository') {
      reply.snapshot.repository.id = 'other'; reply.snapshot.worktrees.forEach((tree) => { tree.repositoryId = 'other'; });
    }
    mockIPC(() => reply);
    await expect(executeCommand(desktopServices, { kind: 'switchBranch', requestId: 'branch-1', target, branch: 'feat/new', branchToken: 'rust-token' })).rejects.toThrow('identity mismatch');
  });

  it('branch and read protocols reject removed actions, null snapshots, missing branchToken, or missing commitToken', () => {
    expect(() => decodeGitBranchReply({ ...branchReply(), action: 'createBranch' })).toThrow('protocol mismatch');
    expect(() => decodeGitBranchReply({ ...branchReply(), action: 'createWorktree' })).toThrow('protocol mismatch');
    expect(() => decodeGitBranchReply({ ...branchReply(), snapshot: null })).toThrow('protocol mismatch');
    expect(() => decodeGitBranchReply({ ...branchReply(), outcome: 'cancelled', snapshot: null })).toThrow('protocol mismatch');
    const reply = repositoryReply(); Reflect.deleteProperty(reply.snapshot!.worktrees[0], 'branchToken');
    expect(() => decodeGitReadReply(reply)).toThrow('protocol mismatch');
    const readMissingCommit = repositoryReply(); Reflect.deleteProperty(readMissingCommit.snapshot!.worktrees[0].files[0], 'commitToken');
    expect(() => decodeGitReadReply(readMissingCommit)).toThrow('protocol mismatch');
  });

  it('start_action, run_session_recovery, and reconcile_action_session bind unified IPC commands', async () => {
    const selections = [{ fileId: 'order', commitToken: 'commit-order' }];
    mockIPC((command, args) => {
      if (command === 'start_action') {
        expect((args as { request: unknown }).request).toEqual({
          requestId: 'cpush-direct-1',
          target,
          modelId: 'm1',
          profile: 'cpush',
          selections,
          extraPrompt: 'keep concise',
        });
        return actionReply('cpush-direct-1');
      }
      if (command === 'run_session_recovery') {
        expect((args as { request: unknown }).request).toEqual({
          requestId: 'pull-1',
          target,
          action: { kind: 'pullRebase' },
          modelId: 'm1',
        });
        return actionReply('pull-1');
      }
      expect(command).toBe('reconcile_action_session');
      return { protocolVersion: 2, session: actionReply('reconcile-1').session };
    });

    await expect(executeCommand(desktopServices, {
      kind: 'startAction',
      profile: 'cpush',
      requestId: 'cpush-direct-1',
      target,
      fileIds: ['order'],
      selections,
      modelId: 'm1',
      extraPrompt: 'keep concise',
    })).resolves.toMatchObject({ kind: 'action', requestId: 'cpush-direct-1' });

    await expect(executeCommand(desktopServices, {
      kind: 'runRecovery',
      requestId: 'pull-1',
      target,
      action: { kind: 'pullRebase' },
      modelId: 'm1',
    })).resolves.toMatchObject({ kind: 'action', requestId: 'pull-1' });

    const observedEvents: unknown[] = [];
    const unsubscribe = desktopServices.actions.subscribe((event) => observedEvents.push(event));
    await desktopServices.actions.reconcileSession(target, 'en');
    unsubscribe();
    expect(observedEvents).toHaveLength(1);

    expect(decodeActionCommandReply(actionReply('ok-plan')).requestId).toBe('ok-plan');
  });

  it('rejects retry replies from a different run, session or frozen scope even on the same worktree', async () => {
    const reply = actionReply('retry-1');
    const command = { kind: 'runRecovery', requestId: reply.requestId, target, runId: 'original',
      messageId: 'choice', action: { kind: 'retryPush' } } as const;
    for (const change of [{ runId: 'other' }, { sessionId: 'other' }, { frozenScopeVersion: 'other' }]) {
      mockIPC(() => ({ ...reply, session: { ...reply.session, runId: command.runId, ...change } }));
      await expect(executeCommand(desktopServices, command)).rejects.toThrow();
    }
    mockIPC(() => ({ ...reply, session: { ...reply.session, runId: command.runId } }));
    await expect(executeCommand(desktopServices, command)).resolves.toMatchObject({ requestId: reply.requestId });
  });

  it('rejects missing commitTokens or recovery runId before invoking desktop IPC', async () => {
    const called = vi.fn(); mockIPC(called);
    await expect(executeCommand(desktopServices, {
      kind: 'startAction',
      profile: 'cpush',
      requestId: 'cpush-1',
      target,
      fileIds: ['order'],
      modelId: 'm1',
      extraPrompt: '',
    })).rejects.toThrow('scope tokens');
    await expect(executeCommand(desktopServices, {
      kind: 'runRecovery',
      requestId: 'resp-1',
      target,
      messageId: 'q-1',
      action: { kind: 'retryPush' },
    })).rejects.toThrow('session identifier');
    expect(called).not.toHaveBeenCalled();
  });

  it('external editor launch binds worktree target, editor, optional line number, and direct repo path', async () => {
    const openReply: GitOpenFileReply = {
      protocolVersion: 1, kind: 'openFile', requestId: 'ide-1', target, editor: 'vscode', filePath: 'src/api/pay.ts', action: 'goto', line: 46,
    };
    mockIPC((command, args) => {
      expect(command).toBe('open_in_editor');
      expect(args).toEqual({ request: { requestId: 'ide-1', target, fileId: 'pay', editor: 'vscode', line: 46 } });
      return openReply;
    });
    await expect(executeCommand(desktopServices, {
      kind: 'openFile', requestId: 'ide-1', target, fileId: 'pay', editor: 'vscode', line: 46,
    })).resolves.toEqual(openReply);

    mockIPC((command, args) => {
      expect(command).toBe('open_in_editor');
      expect(args).toEqual({ request: { requestId: 'ide-path', target, path: 'src/api/pay.ts', editor: 'vscode', line: 46 } });
      return { ...openReply, requestId: 'ide-path' };
    });
    await expect(executeCommand(desktopServices, {
      kind: 'openFile', requestId: 'ide-path', target, path: 'src/api/pay.ts', editor: 'vscode', line: 46,
    })).resolves.toMatchObject({ requestId: 'ide-path', filePath: 'src/api/pay.ts', line: 46 });

    await expect(executeCommand(desktopServices, {
      kind: 'openFile', requestId: 'ide-zero', target, fileId: 'pay', editor: 'vscode', line: 0,
    })).rejects.toThrow('line number');

    mockIPC(() => ({ ...openReply, editor: 'cursor' }));
    await expect(executeCommand(desktopServices, {
      kind: 'openFile', requestId: 'ide-1', target, fileId: 'pay', editor: 'vscode', line: 46,
    })).rejects.toThrow('identity mismatch');
    expect(() => decodeGitOpenFileReply({ ...openReply, action: 'unknown' })).toThrow('protocol mismatch');
  });

  it('workbench persistence v2 load and save validate full snapshot structure without passing local paths or v1 draft fields', async () => {
    const snapshot = repositoryReply('restore', 1).snapshot!;
    mockIPC((command) => {
      if (command === 'load_workbench_state') {
        return {
          protocolVersion: 2, writerId: 3, locale: 'zh', editor: 'cursor', defaultCommitLanguage: 'zh',
          repositorySettings: [{ repositoryId: 'orders', editor: 'rustrover', commitLanguage: 'zh' }],
          activeWorktreeId: 'pay-tree', emptyPrompt: '',
          worktrees: [{ repositoryId: 'orders', worktreeId: 'pay-tree', promptText: 'saved extra instruction', selectedIds: ['order'], scopeVersion: 'scope-1', tab: 'commit' }],
          snapshots: [snapshot], warning: null,
        };
      }
      expect(command).toBe('save_workbench_state');
      return true;
    });
    const restored = await desktopServices.workspace.loadWorkbenchState();
    expect(restored.locale).toBe('zh');
    expect(restored.editor).toBe('cursor');
    expect(restored.repositorySettings).toEqual([{ repositoryId: 'orders', editor: 'rustrover', commitLanguage: 'zh' }]);
    expect(restored.snapshots).toHaveLength(1);
    await expect(desktopServices.workspace.saveWorkbenchState({
      writerId: restored.writerId, revision: 1, locale: 'en', editor: 'cursor', defaultCommitLanguage: 'en', repositorySettings: restored.repositorySettings,
      activeWorktreeId: 'pay-tree', emptyPrompt: '', worktrees: restored.worktrees,
    })).resolves.toBeUndefined();
    expect(restored.writerId).toBe(3);
    mockIPC((command, args) => {
      expect(command).toBe('finish_workbench_restore');
      expect(args).toEqual({ request: { writerId: 3, locale: 'zh' } });
      return { writerId: 3, snapshots: [snapshot], actionSessions: [], warning: null };
    });
    await expect(desktopServices.workspace.finishWorkbenchRestore(3, 'zh')).resolves.toMatchObject({ writerId: 3, snapshots: [snapshot] });
    mockIPC(() => false);
    await expect(desktopServices.workspace.saveWorkbenchState({
      writerId: 2, revision: 10, editor: 'cursor', activeWorktreeId: null, emptyPrompt: '', worktrees: [],
    })).rejects.toThrow();
    expect(() => decodeWorkbenchRestoreReply({ ...restored, editor: 'vim' })).toThrow('protocol mismatch');
    expect(() => decodeWorkbenchRestoreReply({ ...restored, protocolVersion: 1 })).toThrow('protocol mismatch');
  });

  it('protocol preserves partial staging, previousPath, binary flag, and localOnly tracking ref', () => {
    const reply = repositoryReply(); reply.snapshot!.worktrees[0].files[0].previousPath = 'old.ts'; reply.snapshot!.worktrees[0].files[1].binary = true;
    expect(decodeGitReadReply(reply)).toEqual(reply);
  });

  it.each(['protocol', 'negativeCount', 'duplicateWorktree', 'duplicateFile', 'unknownActive', 'missingBinary'])('rejects malformed Git read reply: %s', (kind) => {
    const reply = repositoryReply();
    switch (kind) {
      case 'protocol': Object.assign(reply, { protocolVersion: 99 }); break;
      case 'negativeCount': reply.snapshot!.worktrees[0].files[0].range.added = -1; break;
      case 'duplicateWorktree': reply.snapshot!.worktrees.push(reply.snapshot!.worktrees[0]); break;
      case 'duplicateFile': reply.snapshot!.worktrees[0].files.push(reply.snapshot!.worktrees[0].files[0]); break;
      case 'unknownActive': reply.snapshot!.activeWorktreeId = 'unknown'; break;
      case 'missingBinary': Reflect.deleteProperty(reply.snapshot!.worktrees[0].files[0], 'binary'); break;
    }
    expect(() => decodeGitReadReply(reply)).toThrow('protocol mismatch');
  });

  it('setLocalKeep invokes set_repository_local_keep and validates relative paths and target binding', async () => {
    const observed: unknown[] = [];
    mockIPC((command, args) => {
      observed.push([command, args]);
      const base = repositoryReply('keep-1', 3);
      base.snapshot!.repository.localKeepPaths = ['RELEASE_NOTES.md'];
      base.snapshot!.worktrees[0].files = base.snapshot!.worktrees[0].files.map((f) =>
        f.path === 'RELEASE_NOTES.md' ? { ...f, localKeep: true, commitToken: 'tok-notes-kept' } : f,
      );
      return {
        ...base,
        kind: 'localKeep',
        target,
        snapshot: base.snapshot!,
      };
    });

    const result = await executeCommand(desktopServices, {
      kind: 'setLocalKeep',
      requestId: 'keep-1',
      target,
      paths: ['RELEASE_NOTES.md'],
      keep: true,
      locale: 'en',
    });
    expect(observed).toEqual([[
      'set_repository_local_keep',
      { request: { requestId: 'keep-1', target, paths: ['RELEASE_NOTES.md'], keep: true, locale: 'en' } },
    ]]);
    expect(result && 'kind' in result && result.kind === 'localKeep' ? result.snapshot.repository.localKeepPaths : []).toEqual(['RELEASE_NOTES.md']);

    const unsafeReply = repositoryReply('keep-bad', 4);
    unsafeReply.snapshot!.repository.localKeepPaths = ['../outside.env'];
    expect(() => decodeGitLocalKeepReply({ ...unsafeReply, kind: 'localKeep', target, snapshot: unsafeReply.snapshot })).toThrow('protocol mismatch');

    const gitDirReply = repositoryReply('keep-git', 5);
    gitDirReply.snapshot!.repository.localKeepPaths = ['.git/info/exclude'];
    expect(() => decodeGitLocalKeepReply({ ...gitDirReply, kind: 'localKeep', target, snapshot: gitDirReply.snapshot })).toThrow('protocol mismatch');
  });
});
