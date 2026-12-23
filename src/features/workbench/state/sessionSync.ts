import {
  isMatchingActionTarget,
  type ActionCommandReply,
  type ActionProgressEvent,
  type ActionSessionSnapshot,
  type ActionSessionStatus,
} from '../../../../shared/custom-action-protocol';
import type { GitRepositorySnapshot } from '../../../../shared/git-read-protocol';
import { mergeSnapshot } from './snapshotMerge';
import type { ActiveActionRun, Message, WorkbenchState, Worktree } from './types';

export function toWorktreeSessionStatus(status: ActionSessionStatus): Worktree['sessionStatus'] {
  switch (status) {
    case 'running':
    case 'needsDecision':
    case 'conflict':
    case 'waitingManual':
    case 'pushFailed':
    case 'done':
      return status;
    case 'idle':
    case 'interrupted':
    case 'cancelled':
    case 'failed':
      return 'idle';
  }
}

export function toActiveActionRun(
  session: ActionSessionSnapshot,
  fallbackSessionId: string,
  fallbackScopeVersion: string,
  extraPrompt = session.extraPrompt,
): ActiveActionRun {
  return {
    profile: session.profile,
    activity: session.activity,
    runId: session.runId,
    actionId: session.actionId,
    actionLabel: session.actionLabel,
    frozenTarget: {
      repositoryId: session.repositoryId,
      worktreeId: session.worktreeId,
      sessionId: session.sessionId || fallbackSessionId,
      scopeVersion: session.frozenScopeVersion || fallbackScopeVersion,
    },
    frozenFileIds: session.frozenFileIds,
    extraPrompt,
    modelId: session.modelId,
    ...(session.pendingCallId ? { pendingCallId: session.pendingCallId } : {}),
    timeline: session.timeline,
    qaLog: session.qaLog,
    commits: session.commits,
    links: session.links,
    canRetryRemaining: session.canRetryRemaining,
    firstPushBranch: session.firstPushBranch,
  };
}

export interface ApplyActionSnapshotOptions {
  repositorySnapshot?: GitRepositorySnapshot;
  expandDockOnSettle?: boolean;
  suppressExpand?: boolean;
  isSettledReply?: boolean;
  expectedRunId?: string;
}

export function applyActionSnapshot(
  state: WorkbenchState,
  session: ActionSessionSnapshot,
  options: ApplyActionSnapshotOptions = {},
): WorkbenchState {
  const {
    repositorySnapshot,
    expandDockOnSettle,
    suppressExpand = false,
    isSettledReply = false,
    expectedRunId,
  } = options;
  const previousTree = state.worktrees.find(
    (tree) => tree.repositoryId === session.repositoryId && tree.worktreeId === session.worktreeId,
  );
  if (!previousTree || (session.gitMetadataId !== undefined && session.gitMetadataId !== previousTree.gitMetadataId)
    || (previousTree.gitMetadataId && session.gitMetadataId === undefined && session.sessionId !== previousTree.sessionId)) return state;
  const previousRun = previousTree.activeRun;
  if (expectedRunId && previousRun?.runId !== expectedRunId) {
    return state;
  }
  // Streaming events can update an existing run, never start one or reopen a
  // closed one. Standalone Pull has no actionStarted; its reply owns admission.
  const sameRun = previousRun?.runId === session.runId;
  const closed = previousTree.sessionStatus === 'idle' || previousTree.sessionStatus === 'done';
  if (!isSettledReply && (!sameRun || closed)) return state;
  if (previousRun && sameRun) {
    if (!isMatchingActionTarget(session, previousRun.frozenTarget) || session.profile !== previousRun.profile
      || session.actionId !== previousRun.actionId) return state;
    if (closed && (session.status !== 'done' || previousTree.sessionStatus !== 'done'
      || session.message?.id !== previousTree.messages[0]?.id)) return state;
  } else if (previousRun && (!closed || session.profile !== 'pullRebase')) {
    return state;
  }
  if (previousTree.closedRunId === session.runId) return state;

  // The optimistic start locks editing. Only the first matching host snapshot consumes
  // the submitted draft. Recovery, follow-ups and restored runs have no draft revision.
  const submitted = sameRun && previousRun.promptRevisionAtStart === previousTree.prompt.revision
    ? previousTree.prompt : undefined;
  const extraPrompt = session.extraPrompt ?? (sameRun ? previousRun.extraPrompt : undefined)
    ?? (submitted?.text.trim() ? submitted.text : undefined);

  const nextState = repositorySnapshot ? mergeSnapshot(state, repositorySnapshot, false) : state;
  if (!nextState.worktrees.some((tree) => tree.repositoryId === session.repositoryId
    && tree.worktreeId === session.worktreeId && tree.sessionId === previousTree.sessionId
    && tree.readError?.kind !== 'notInitialized')) return nextState;

  const nextSessionStatus = toWorktreeSessionStatus(session.status);

  return {
    ...nextState,
    worktrees: nextState.worktrees.map((tree) => {
      if (tree.repositoryId !== session.repositoryId || tree.worktreeId !== session.worktreeId) {
        return tree;
      }
      const nextMessages: Message[] = session.message ? [session.message] : [];
      // A stopped C-Push without commits returns idle; cancelled actions may have no card.
      if (!nextMessages.length && extraPrompt && nextSessionStatus === 'idle') {
        const stopped = session.status === 'idle' || session.status === 'cancelled';
        nextMessages.push({
          id: `result-${session.runId}`, kind: stopped ? 'stopped' : 'error',
          title: session.actionLabel, description: stopped ? '' : session.summary,
        });
      }
      const nextPrompt = submitted?.text && tree.prompt.revision === submitted.revision
        && (!session.extraPrompt || session.extraPrompt === submitted.text)
        ? { text: '', revision: tree.prompt.revision + 1 }
        : tree.prompt;
      const shouldAutoExpandLiveQuestion = session.status === 'needsDecision'
        && Boolean(session.pendingCallId)
        && !suppressExpand
        && (tree.worktreeId === nextState.activeWorktreeId || session.profile === 'customAction');
      const shouldExpandSettledFailure = isSettledReply
        && session.status === 'failed'
        && Boolean(session.message)
        && !suppressExpand;
      const nextDockExpanded = session.autoCollapse || session.status === 'idle' || session.status === 'cancelled'
        ? false
        : shouldAutoExpandLiveQuestion || shouldExpandSettledFailure
          ? true
          : expandDockOnSettle
            ? true
            : tree.dockExpanded;

      const keepActiveRun = nextSessionStatus !== 'idle' || nextMessages.length > 0;
      return {
        ...tree,
        sessionStatus: nextSessionStatus,
        closedRunId: keepActiveRun ? undefined : session.runId,
        dockExpanded: nextDockExpanded,
        messages: nextMessages,
        prompt: nextPrompt,
        activeRun: keepActiveRun
          ? toActiveActionRun(session, tree.sessionId, tree.scopeVersion, extraPrompt)
          : undefined,
      };
    }),
  };
}

export function finishActionCommand(
  state: WorkbenchState,
  reply: ActionCommandReply,
  expandDockOnSettle?: boolean,
  suppressExpand = false,
): WorkbenchState {
  return applyActionSnapshot(state, reply.session, {
    repositorySnapshot: reply.repositorySnapshot,
    expandDockOnSettle,
    suppressExpand,
    isSettledReply: true,
  });
}

export function receiveActionProgress(
  state: WorkbenchState,
  progress: ActionProgressEvent,
  suppressExpand = false,
  expectedRunId?: string,
): WorkbenchState {
  return applyActionSnapshot(state, progress.session, {
    repositorySnapshot: progress.repositorySnapshot,
    suppressExpand,
    expectedRunId,
  });
}
