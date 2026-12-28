import { useEffect, useEffectEvent, useRef, useState, type MutableRefObject } from 'react';
import { getMessages } from '../../../i18n';
import { activationFetchRequest, fetchRemoteRequest, type ActivationRead } from '../state/branchManagement';
import { FetchHistory } from '../state/fetchHistory';
import { targetOf, type Repository, type Target, type WorkbenchState, type Worktree } from '../state/workbench';
import type { NotifyFn, WorkbenchDispatch } from '../types';
import { pendingRepositoryPicker } from './commandHandlers';
import type { useWorkbenchCommands } from './useWorkbenchCommands';

type FetchRequest = NonNullable<ReturnType<typeof activationFetchRequest> | ReturnType<typeof fetchRemoteRequest>>;

interface RemoteRefreshParams {
  state: WorkbenchState;
  latestState: MutableRefObject<WorkbenchState>;
  repository?: Repository;
  worktree?: Worktree;
  ready: boolean;
  blocked: boolean;
  commands: Pick<ReturnType<typeof useWorkbenchCommands>, 'execute' | 'inFlight'>;
  dispatch: WorkbenchDispatch;
  notify: NotifyFn;
}

export function useRemoteRefresh({ state, latestState, repository, worktree, ready, blocked,
  commands: { execute, inFlight }, dispatch, notify }: RemoteRefreshParams) {
  const [history, setHistory] = useState(() => new FetchHistory());
  const [activationRead, setActivationRead] = useState<ActivationRead>();
  const latestActivation = useRef<string | undefined>(undefined);
  const queuedSwitch = useRef<{ target: Target; preserveFeedback: boolean } | undefined>(undefined);

  function canFetch(id: string) {
    return ready && !blocked && !pendingRepositoryPicker(inFlight.current)
      && !['write', 'action', 'pull', 'refresh'].some((kind) => inFlight.current.has(`${id}:${kind}`))
      && !Array.from(inFlight.current).some((key) => key.startsWith(`${id}:localKeep:`));
  }

  function runFetch(repo: Repository, request: FetchRequest) {
    const { operation } = request;
    if (inFlight.current.has(`${repo.id}:write`) || !history.shouldFetch(repo, operation, performance.now())) return;
    void execute({ kind: 'localGit', ...request }, true).then((success) => {
      const completedAt = performance.now();
      setHistory((previous) => previous.withResult(repo, operation, success, completedAt));
    });
  }

  function fetchRemote(remote: string) {
    if (!worktree || !repository) return;
    const request = fetchRemoteRequest(latestState.current, worktree, remote, crypto.randomUUID());
    if (request) runFetch(repository, request);
    else notify(getMessages(state.locale).localGit.stale, worktree.worktreeId, { tone: 'warning' });
  }

  function checkRemote(scope: 'upstream' | 'branchList', read?: ActivationRead) {
    if (!worktree || repository?.readSequence === undefined || !canFetch(worktree.repositoryId)
      || document.visibilityState !== 'visible') return;
    const current = read ?? { ...targetOf(worktree), gitMetadataId: worktree.gitMetadataId, readSequence: repository.readSequence };
    const request = activationFetchRequest(state, current, crypto.randomUUID(), scope);
    if (request) runFetch(repository, request);
  }

  function refreshOnReturn(tree: Worktree, preserveFeedback = true) {
    if (!ready || pendingRepositoryPicker(inFlight.current)) return;
    const target = targetOf(tree);
    const requestId = crypto.randomUUID();
    if (canFetch(target.repositoryId)) latestActivation.current = requestId;
    void execute({ kind: 'refresh', target, requestId, locale: state.locale }, preserveFeedback, {
      onReply(reply) {
        if (latestActivation.current === requestId && reply && 'snapshot' in reply && reply.snapshot?.repository.id === target.repositoryId
          && reply.snapshot.activeWorktreeId === target.worktreeId) {
          setActivationRead({ ...target, gitMetadataId: tree.gitMetadataId, readSequence: reply.snapshot.readSequence });
        }
      },
    });
  }

  function switchWorktree(worktreeId: string, expand?: boolean, preserveFeedback = false) {
    const next = latestState.current.worktrees.find((tree) => tree.worktreeId === worktreeId);
    if (!next) return;
    dispatch({ type: 'switch', worktreeId, expand });
    // A linked worktree shares the previous checkout's read/write slot.
    // Navigate immediately, then refresh only the last selected destination.
    const id = next.repositoryId;
    const wait = inFlight.current.has(`${id}:refresh`) || latestState.current.repositoryBranches[id]?.fetching;
    queuedSwitch.current = wait ? { target: targetOf(next), preserveFeedback } : undefined;
    if (!wait) refreshOnReturn(next, preserveFeedback);
  }

  const resumeSwitch = useEffectEvent(() => {
    const queued = queuedSwitch.current;
    if (!queued) return;
    const { repositoryId, worktreeId, sessionId } = queued.target;
    if (state.repositoryReads[repositoryId] || state.repositoryBranches[repositoryId]?.fetching) return;
    queuedSwitch.current = undefined;
    if (worktree?.repositoryId === repositoryId && worktree.worktreeId === worktreeId && worktree.sessionId === sessionId) {
      refreshOnReturn(worktree, queued.preserveFeedback);
    }
  });
  useEffect(() => { resumeSwitch(); }, [state.repositoryReads, state.repositoryBranches]);

  // Restore, open and checkout already supply a local snapshot. Switching
  // worktrees and returning from an IDE must first accept the fresh local read.
  const checkUpstream = useEffectEvent((read?: ActivationRead) => checkRemote('upstream', read));
  useEffect(() => {
    checkUpstream();
  }, [ready, worktree?.repositoryId, worktree?.worktreeId, worktree?.branch, worktree?.detached]);
  useEffect(() => {
    if (activationRead) checkUpstream(activationRead);
  }, [activationRead]);

  const onReturn = useEffectEvent(() => {
    if (worktree && document.visibilityState === 'visible') refreshOnReturn(worktree);
  });
  useEffect(() => {
    if (!ready) return;
    let wasHidden = document.visibilityState === 'hidden';
    const refresh = () => onReturn();
    const visibilityChanged = () => {
      if (wasHidden && document.visibilityState === 'visible') refresh();
      wasHidden = document.visibilityState === 'hidden';
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', visibilityChanged);
    };
  }, [ready]);

  return {
    switchWorktree, fetchRemote,
    focusFromTray: (id: string, expand?: boolean) => switchWorktree(id, expand, true),
    onBranchMenuOpen: () => checkRemote('branchList'),
    branchListLocalOnly: repository && history.listFailed(repository),
  };
}
