import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeActionSessionSnapshot, isMatchingActionTarget, type SessionRecoveryRequest } from './custom-action-protocol';
import { decodeGitHistoryDetail, decodeGitHistoryPage, decodeToolsWindowSelection } from './git-history-protocol';
import { decodeGitReadReply } from './git-read-protocol';
import { decodeCloneDestination, decodeCloneProgress, decodeCloneReply } from './repository-clone-protocol';
import type { TrayStateSnapshot } from './tray-protocol';
import {
  decodeWorkbenchRestoreReply,
  WORKBENCH_PERSISTENCE_PROTOCOL_VERSION,
  type WorkbenchSaveRequest,
} from './workbench-persistence-protocol';

function readFixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
}

describe('Cross-language TS <-> Rust protocol golden contracts', () => {
  it('decodes golden C-Push session fixture including live pendingCallId, card, questionnaire, and links', () => {
    const raw = readFixture('cpush-session.json');
    const decoded = decodeActionSessionSnapshot(raw);
    expect(decoded.runId).toBe('run-contract-cpush-1');
    expect(decoded.profile).toBe('cpush');
    expect(decoded.status).toBe('needsDecision');
    expect(decoded.pendingCallId).toBe('tc-1');
    expect(decoded.message?.card?.tone).toBe('info');
    expect(decoded.message?.card?.blocks).toEqual([
      { type: 'markdown', content: 'Code and release notes are both selected.' },
    ]);
    expect(decoded.message?.questionnaire?.questions).toHaveLength(1);
    expect(decoded.message?.links).toEqual([
      { label: 'PR #101', url: 'https://github.com/acme/orders/pull/101' },
    ]);
  });

  it('decodes the typed first-push decision and checks the confirmation scope', () => {
    const { request, session } = readFixture('first-push.json') as { request: SessionRecoveryRequest; session: Record<string, unknown> };
    const decoded = decodeActionSessionSnapshot(session);
    expect(decoded.firstPushBranch).toBe('feat/pay');
    expect(decoded.message?.id).toBe(request.messageId);
    expect(decoded.runId).toBe(request.runId);
    expect(isMatchingActionTarget(decoded, request.target)).toBe(true);
    expect(request.action).toEqual({ kind: 'bindRemoteAndPush', url: 'git@example.test:orders.git' });
    expect(() => decodeActionSessionSnapshot({ ...session, firstPushBranch: 'unconfirmed' })).toThrow();
    expect(() => decodeActionSessionSnapshot({ ...session, status: 'running' })).toThrow();
    expect(() => decodeActionSessionSnapshot({ ...session, pendingCallId: 'live-agent-question' })).toThrow();
  });

  it('decodes golden Custom Action session fixture with commits and links', () => {
    const raw = readFixture('action-session.json');
    const decoded = decodeActionSessionSnapshot(raw);
    expect(decoded.runId).toBe('run-contract-action-1');
    expect(decoded.profile).toBe('customAction');
    expect(decoded.status).toBe('done');
    expect(decoded.links).toHaveLength(2);
    expect(decoded.commits).toHaveLength(1);
  });

  it('decodes golden repository read reply fixture and composes valid WorkbenchRestoreReply', () => {
    const readRaw = readFixture('repository-snapshot.json');
    const readDecoded = decodeGitReadReply(readRaw);
    expect(readDecoded.snapshot?.repository.id).toBe('repo-orders');
    expect(readDecoded.snapshot?.repository.hasRemotes).toBe(true);
    expect(readDecoded.snapshot?.repository.gitMetadataId).toBe('fixture-common-dir');
    expect(readDecoded.snapshot?.worktrees[0].gitMetadataId).toBe('fixture-checkout');
    expect(readDecoded.snapshot?.commitSelection?.remaining).toEqual([{ fileId: 'file-order', contentVersion: 'cv-1' }]);
    expect(() => decodeGitReadReply({ ...readDecoded, snapshot: { ...readDecoded.snapshot, commitSelection: { worktreeId: 'other', remaining: [] } } })).toThrow();
    expect(readDecoded.snapshot?.worktrees[0].files[0].range.kind).toBe('partial');
    expect(readDecoded.snapshot?.worktrees[0].submoduleChanges).toEqual(['vendor/unstaged']);
    expect(readDecoded.snapshot?.worktrees[0].files[1]).toMatchObject({ path: 'vendor/skill', submodule: true });

    const saveRaw = readFixture('workbench-save.json') as WorkbenchSaveRequest;
    const cpushRaw = readFixture('cpush-session.json');
    const actionRaw = readFixture('action-session.json');
    const restored = decodeWorkbenchRestoreReply({
      protocolVersion: WORKBENCH_PERSISTENCE_PROTOCOL_VERSION,
      locale: saveRaw.locale,
      theme: saveRaw.theme,
      editor: saveRaw.editor,
      defaultCommitLanguage: saveRaw.defaultCommitLanguage,
      repositorySettings: saveRaw.repositorySettings,
      windowPreferences: saveRaw.windowPreferences,
      navigationUsage: saveRaw.navigationUsage,
      installedEditors: ['idea', 'rustrover'],
      activeWorktreeId: saveRaw.activeWorktreeId,
      emptyPrompt: saveRaw.emptyPrompt,
      worktrees: saveRaw.worktrees,
      snapshots: [readDecoded.snapshot],
      actionSessions: [cpushRaw, actionRaw],
      warning: null,
    });
    expect(restored.locale).toBe('zh');
    expect(restored.actionSessions).toHaveLength(2);
    expect(restored.snapshots).toHaveLength(1);
    expect(restored.navigationUsage).toEqual(saveRaw.navigationUsage);
    expect(() => decodeWorkbenchRestoreReply({
      ...restored, navigationUsage: [{ repositoryId: 'repo-orders', visits: -1, branches: [] }],
    })).toThrow();
    expect(() => decodeWorkbenchRestoreReply({
      ...restored,
      navigationUsage: [{ repositoryId: 'repo-orders', visits: 0, branches: [], runCommands: [{ commandId: 'run-dev', starts: 0 }] }],
    })).toThrow();
  });

  it('validates clone destination tokens, progress, and completed downloads separately from opens', () => {
    const fixture = readFixture('repository-clone.json') as Record<string, unknown>;
    expect(decodeCloneDestination(fixture.pick, 'pick-1')).toEqual(fixture.pick);
    expect(decodeCloneProgress(fixture.progress)).toEqual(fixture.progress);
    expect(decodeCloneProgress({ phase: 'receiving', percent: 101 })).toBeUndefined();
    expect(decodeCloneProgress({ phase: 'opening', percent: 75 })).toBeUndefined();
    expect(decodeCloneReply(fixture.cancelled, 'clone-1')).toEqual(fixture.cancelled);
    expect(decodeCloneReply(fixture.cloned, 'clone-1')).toEqual(fixture.cloned);
    expect(() => decodeCloneReply(fixture.cloned, 'other-clone')).toThrow();
    const snapshot = decodeGitReadReply(readFixture('repository-snapshot.json')).snapshot!;
    expect(() => decodeCloneReply({ protocolVersion: 1, requestId: 'clone-1', outcome: {
      kind: 'cloned', path: '/different/folder', snapshot,
    } }, 'clone-1')).toThrow();
  });

  it('decodes the Git history scope, merge graph, and immutable diff metadata', () => {
    const raw = readFixture('git-history.json') as Record<string, unknown>;
    const selection = decodeToolsWindowSelection(raw.selection);
    const page = decodeGitHistoryPage(raw.page);
    const detail = decodeGitHistoryDetail(raw.detail);
    expect(selection).toMatchObject({ kind: 'gitHistory', context: { target: page.target, editor: 'idea' } });
    expect(page.commits[0].parents).toHaveLength(2);
    expect(detail.comparisonParent).toBe(page.commits[0].parents[0]);
    expect(detail.files[0].path).toBe('src/payment/retry.ts');
    expect(() => decodeGitHistoryDetail({ ...detail, comparisonParent: 'HEAD' })).toThrow();
    expect(() => decodeGitHistoryDetail({ ...detail, files: [{ ...detail.files[0], path: '../outside' }] })).toThrow();
    expect(() => decodeGitHistoryPage({ ...page, commits: [{ ...page.commits[0], parents: ['HEAD~1'] }] })).toThrow();
  });

  it('validates golden TrayStateSnapshot fixture shape', () => {
    const tray = readFixture('tray-state.json') as TrayStateSnapshot;
    expect(tray.protocolVersion).toBe(1);
    expect(tray.liquidGlass).toBe(true);
    expect(tray.hasUpdate).toBe(true);
    expect(tray.repositories[0]).toMatchObject({
      repositoryId: 'repo-orders',
      sessionStatus: 'needsDecision',
      localKeepCount: 2,
    });
  });
});
