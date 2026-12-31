import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeActionSessionSnapshot, decodeCustomActionConfig, isMatchingActionTarget, type SessionRecoveryRequest } from './custom-action-protocol';
import { decodeCleanupPreview, decodeCleanupReport } from './cleanup-protocol';
import cleanup from './fixtures/local-cleanup.json';
import { decodeGitHistoryDetail, decodeGitHistoryPage, decodeToolsWindowSelection } from './git-history-protocol';
import { decodeGitReadReply } from './git-read-protocol';
import { decodeCloneDestination, decodeCloneProgress, decodeCloneReply } from './repository-clone-protocol';
import { hasValidRunTargets, type TrayStateSnapshot } from './tray-protocol';
import runFixture from './fixtures/run-instance.json';
import { decodeRunLogs, decodeRunLogBatch, decodeRunProcesses, runTarget } from './run-process-protocol';
import {
  decodeWorkbenchRestoreReply,
  decodeWorkbenchRepositoryBatch,
  WORKBENCH_PERSISTENCE_PROTOCOL_VERSION,
  type WorkbenchSaveRequest,
} from './workbench-persistence-protocol';

function readFixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
}

describe('Cross-language TS <-> Rust protocol golden contracts', () => {
  it('validates cleanup revisions, selected counts and the exact removed run IDs', () => {
    const preview = decodeCleanupPreview(cleanup.preview);
    expect(preview).toEqual(cleanup.preview);
    const request = { temporary: preview.temporary!.group, history: preview.history!.group };
    expect(request).toEqual(cleanup.selection);
    expect(decodeCleanupReport(cleanup.report, request)).toEqual(cleanup.report);
    const temporary = { group: { count: 1, revision: '' }, bytes: 42 };
    expect(() => decodeCleanupPreview({ ...preview, temporary })).toThrow();
    expect(() => decodeCleanupReport(cleanup.report, { ...request, history: null })).toThrow();
    expect(() => decodeCleanupReport({ ...cleanup.report, skipped: -1 }, request)).toThrow();
    expect(() => decodeCleanupReport({ ...cleanup.report, removedRunIds: [''] }, request)).toThrow();
    expect(() => decodeCleanupReport({ ...cleanup.report, temporaryRemoved: 2 }, request)).toThrow();
  });

  it('accepts unavailable cleanup sizes but rejects invalid totals and unexpected build paths', () => {
    const preview = cleanup.preview;
    const unavailable = { temporary: { ...preview.temporary, bytes: null }, history: null, builds: [] };
    expect(decodeCleanupPreview(unavailable)).toEqual(unavailable);
    for (const bytes of [-1, 0.1, Number.MAX_SAFE_INTEGER + 1, undefined]) {
      expect(() => decodeCleanupPreview({ ...preview, history: { ...preview.history, bytes } })).toThrow();
      expect(() => decodeCleanupPreview({ ...preview, builds: [{ directory: 'target/debug', bytes }] })).toThrow();
    }
    expect(() => decodeCleanupPreview({ ...preview, builds: [{ directory: '../debug', bytes: 0 }] })).toThrow();
    expect(() => decodeCleanupPreview({ ...preview, builds: [preview.builds[0], preview.builds[0]] })).toThrow();
  });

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

  it('decodes the offered upstream choices and rejects missing, duplicate or unbound targets', () => {
    const pending = decodeActionSessionSnapshot(readFixture('upstream-choice.json'));
    expect(pending.activity).toEqual({ kind: 'needsDecision', decision: 'chooseUpstream' });
    const message = pending.message!;
    const [corp, other, keep] = message.options!;
    expect(other.recoveryAction).toEqual({ kind: 'retryPush', setUpstreamRemote: 'corp-other' });
    expect(keep.recoveryAction).toEqual({ kind: 'dismissSession' });
    for (const options of [
      [corp, other], [keep], [corp, { ...other, recoveryAction: corp.recoveryAction }, keep],
      [keep, { ...corp, recoveryAction: { kind: 'retryPush' } }],
      [keep, { ...corp, recoveryAction: { kind: 'retryPush', setUpstreamRemote: ' ' } }],
      [keep, { ...corp, recoveryAction: { ...corp.recoveryAction, url: 'untrusted' } }],
      [keep, { ...corp, recoveryAction: { kind: 'continueSubmitCleanup' } }],
    ]) expect(() => decodeActionSessionSnapshot({ ...pending, message: { ...message, options } })).toThrow();
    expect(() => decodeActionSessionSnapshot({ ...pending, pendingCallId: 'live' })).toThrow();
    expect(() => decodeActionSessionSnapshot({ ...pending, status: 'done' })).toThrow();
  });

  it('binds retries, manual handoff and Agent resolution to their host decisions, not button IDs', () => {
    const base = decodeActionSessionSnapshot(readFixture('upstream-choice.json'));
    const cases = readFixture('recovery-decisions.json') as Array<{
      status: string; kind: string; canRetryRemaining: boolean; activity?: unknown; actions: SessionRecoveryRequest['action'][];
    }>;
    for (const { status, kind, canRetryRemaining, activity, actions } of cases) {
      const options = actions.map((recoveryAction, index) => ({ id: `choice-${index}`, label: 'Option', recoveryAction }));
      const message = { id: 'opaque-card', kind, title: 'Recovery', description: '', options };
      const input = { ...base, status, canRetryRemaining, activity, message };
      expect(decodeActionSessionSnapshot(input).message?.options?.map((o) => o.recoveryAction)).toEqual(actions);
      for (const patch of [
        { pendingCallId: 'live' }, { canRetryRemaining: !canRetryRemaining }, { status: 'done' },
        { message: { ...message, options: [...options, options[0]] } },
        { message: { ...message, options: [{ ...options[0], recoveryAction: { kind: 'pullRebase' } }] } },
        { message: { ...message, options: [{ ...options[0], recoveryAction: { kind: 'agentConflictMerge', instruction: 'unexpected' } }] } },
        { message: { ...message, options: [{ ...options[0], recoveryAction: { kind: 'retryPush', setUpstreamRemote: 'changed' } }, ...options.slice(1)] } },
      ]) expect(() => decodeActionSessionSnapshot({ ...input, ...patch })).toThrow();
      if (actions.some((a) => a.kind === 'retryPush' || a.kind === 'retryRemainingCommits')) {
        expect(() => decodeActionSessionSnapshot({ ...input, profile: 'pullRebase' })).toThrow();
      }
    }
  });

  it('decodes the two host cleanup choices without relying on presentation IDs', () => {
    const pending = decodeActionSessionSnapshot(readFixture('submit-cleanup.json'));
    expect(pending.activity).toEqual({ kind: 'needsDecision', decision: 'submitCleanup' });
    const message = pending.message!;
    const [resume, keep] = message.options!;
    expect(resume.recoveryAction).toEqual({ kind: 'continueSubmitCleanup' });
    expect(keep.recoveryAction).toEqual({ kind: 'dismissSession' });
    for (const invalid of [
      { profile: 'cpush' }, { status: 'done' }, { activity: undefined }, { pendingCallId: 'live' },
      { canRetryRemaining: true }, { activity: { kind: 'needsDecision', decision: 'unknown' } },
      { message: null }, { message: { ...message, questionnaire: { questions: [] } } },
    ]) expect(() => decodeActionSessionSnapshot({ ...pending, ...invalid })).toThrow();
    for (const options of [
      [resume], [resume, { ...keep, id: resume.id }], [resume, { ...keep, recoveryAction: resume.recoveryAction }],
      [keep, { ...resume, recoveryAction: { kind: 'retryPush' } }],
      [keep, { ...resume, recoveryAction: { kind: 'continueSubmitCleanup', target: 'other' } }],
    ]) expect(() => decodeActionSessionSnapshot({ ...pending, message: { ...message, options } })).toThrow();
  });

  it('decodes golden Custom Action session fixture with commits and links', () => {
    const raw = readFixture('action-session.json');
    const decoded = decodeActionSessionSnapshot(raw);
    expect(decoded.runId).toBe('run-contract-action-1');
    expect(decoded.extraPrompt).toBe('Keep the release notes separate.');
    expect(() => decodeActionSessionSnapshot({ ...decoded, extraPrompt: 42 })).toThrow();
    expect(decodeActionSessionSnapshot({ ...decoded, extraPrompt: undefined }).extraPrompt).toBeUndefined();
    expect(decoded.profile).toBe('customAction');
    expect(decoded.status).toBe('done');
    expect(decoded.activity).toEqual({ kind: 'done', outcome: 'completed', clearPrompt: false });
    const activity = { kind: 'running', phase: 'committing', canCancel: false };
    expect(decodeActionSessionSnapshot({ ...decoded, status: 'running', activity }).activity).toEqual(activity);
    expect(() => decodeActionSessionSnapshot({ ...decoded, activity })).toThrow();
    expect(() => decodeActionSessionSnapshot({ ...decoded, status: 'running', activity: { ...activity, phase: 'wrong' } })).toThrow();
    expect(() => decodeActionSessionSnapshot({ ...decoded, activity: { kind: 'done', outcome: 'keptLocal', clearPrompt: 1 } })).toThrow();
    expect(decoded.links).toHaveLength(2);
    expect(decoded.commits).toHaveLength(1);
  });

  it('distinguishes inherited thinking from an explicit Off and rejects unknown action levels', () => {
    const action = { id: 'notes', label: 'Notes', prompt: 'Summarize changes' };
    expect(decodeCustomActionConfig(action)).toStrictEqual(action);
    expect(decodeCustomActionConfig({ ...action, thinkingLevel: null })).toStrictEqual(action);
    for (const thinkingLevel of ['off', 'low', 'medium', 'high']) {
      expect(decodeCustomActionConfig({ ...action, thinkingLevel })).toStrictEqual({ ...action, thinkingLevel });
    }
    for (const thinkingLevel of ['inherit', 'invalid', false, 1]) {
      expect(() => decodeCustomActionConfig({ ...action, thinkingLevel })).toThrow();
    }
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
      writerId: 2,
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
    expect(restored.repositorySettings?.[0].customActions?.[0].thinkingLevel).toBe('high');
    expect(restored.actionSessions).toHaveLength(2);
    expect(restored.writerId).toBe(2);
    const order = ['repo-orders', 'repo-cli'];
    expect(decodeWorkbenchRestoreReply({ ...restored, repositoryOrder: order }).repositoryOrder).toEqual(order);
    expect(() => decodeWorkbenchRestoreReply({ ...restored, repositoryOrder: ['repo-orders', 'repo-orders'] })).toThrow();
    const batch = { writerId: 2, snapshots: [readDecoded.snapshot], actionSessions: [actionRaw], warning: null };
    expect(decodeWorkbenchRepositoryBatch(batch, 2).snapshots).toEqual(restored.snapshots);
    expect(() => decodeWorkbenchRepositoryBatch(batch, 1)).toThrow();
    expect(() => decodeWorkbenchRepositoryBatch({ ...batch, snapshots: [] }, 2)).toThrow();
    expect(() => decodeWorkbenchRepositoryBatch({ ...batch, snapshots: [readDecoded.snapshot, readDecoded.snapshot] }, 2)).toThrow();
    for (const writerId of [0, -1, 0x1_0000_0000, 0.1, '1']) {
      expect(() => decodeWorkbenchRestoreReply({ ...restored, writerId })).toThrow();
    }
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

  it('binds log reads and controls to one valid run generation', () => {
    const { snapshot, batch, target } = runFixture;
    expect(runTarget(decodeRunProcesses([snapshot])[0])).toEqual(target);
    expect(decodeRunLogBatch(batch).generation).toBe(target.generation);
    expect(decodeRunLogs({ process: snapshot, lines: batch.lines }, target).lines).toEqual(batch.lines);
    expect(() => decodeRunLogs({ process: snapshot, lines: batch.lines }, { ...target, generation: 1 })).toThrow();
    expect(() => decodeRunLogs({ lines: batch.lines }, target)).toThrow();
    expect(() => decodeRunProcesses([{ ...snapshot, revision: -1 }])).toThrow();
    expect(() => decodeRunProcesses([snapshot, snapshot])).toThrow();
    for (const generation of [undefined, 0, '8', 1.5]) {
      expect(() => decodeRunProcesses([{ ...snapshot, generation }])).toThrow();
      expect(() => decodeRunLogBatch({ ...batch, generation })).toThrow();
    }
  });

  it('validates golden TrayStateSnapshot fixture shape', () => {
    const tray = readFixture('tray-state.json') as TrayStateSnapshot;
    expect(tray.protocolVersion).toBe(1);
    expect(tray.liquidGlass).toBe(true);
    expect(tray.hasUpdate).toBe(true);
    expect(hasValidRunTargets(tray)).toBe(true);
    expect(tray.runningServices?.[0].generation).toBe(3);
    expect(hasValidRunTargets({ ...tray, runningServices: [{ ...tray.runningServices![0], generation: 0 }] })).toBe(false);
    expect(tray.repositories[0]).toMatchObject({
      repositoryId: 'repo-orders',
      sessionStatus: 'needsDecision',
      localKeepCount: 2,
    });
  });
});
