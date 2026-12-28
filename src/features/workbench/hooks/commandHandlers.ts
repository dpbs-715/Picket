import type { MutableRefObject } from 'react';
import { isDesktopCommandError, isModelCommandError } from '../../../desktop/errors';
import { getMessages } from '../../../i18n';
import { isRepositoryPickerCommand, type RepositoryPickerKind, type WorkbenchCommand, type WorkbenchCommandReply } from '../commands';
import type { ActionService, RepositoryService } from '../services';
import {
  editors,
  splitPath,
  type WorkbenchState,
} from '../state/workbench';
import { WORKBENCH_NOTICE_KEY, type NotifyFn, type WorkbenchDispatch } from '../types';

export interface CommandObservers {
  onReply?(reply: WorkbenchCommandReply): void;
  onReject?(error: unknown): void;
}

export interface CommandReplyContext {
  latestState: MutableRefObject<WorkbenchState>;
  backend: Pick<ActionService, 'reconcileSession'>;
  dispatch: WorkbenchDispatch;
  notify: NotifyFn;
  isEditingCommitInput: () => boolean;
  latestLocalKeepRequestByRepo: MutableRefObject<Record<string, string>>;
}

export interface CommandErrorContext {
  latestState: MutableRefObject<WorkbenchState>;
  backend: Pick<RepositoryService, 'repositoryReadsAvailable'>;
  dispatch: WorkbenchDispatch;
  notify: NotifyFn;
  triggerRefresh: (target: Extract<WorkbenchCommand, { target: unknown }>['target']) => void;
  isEditingCommitInput: () => boolean;
  showInlineError?: boolean;
}

const repositoryPickerKeys: Record<RepositoryPickerKind, string> = {
  openRepository: 'global:openRepository',
  createLocalRepository: 'global:createLocalRepository',
};

export function pendingRepositoryPicker(keys: Iterable<string>): RepositoryPickerKind | undefined {
  for (const key of keys) {
    if (key === repositoryPickerKeys.openRepository) return 'openRepository';
    if (key === repositoryPickerKeys.createLocalRepository) return 'createLocalRepository';
  }
  return undefined;
}

export function isAutomaticFetch(command: WorkbenchCommand) {
  return command.kind === 'localGit' && (command.operation.kind === 'fetchUpstream' || command.operation.kind === 'fetchBranchList');
}

export function commandInFlightKey(command: WorkbenchCommand, targetKey: string): string {
  if (command.kind === 'switchBranch' || command.kind === 'checkoutRemoteBranch' || command.kind === 'bindRepositoryRemote' || command.kind === 'localGit') {
    return `${command.target.repositoryId}:write`;
  }
  if (command.kind === 'runRecovery' && command.action.kind === 'pullRebase') {
    return `${command.target.repositoryId}:pull`;
  }
  if (command.kind === 'startAction') {
    return `${command.target.repositoryId}:action`;
  }
  if (command.kind === 'setLocalKeep') {
    return `${command.target.repositoryId}:localKeep:${command.requestId}`;
  }
  if (isRepositoryPickerCommand(command)) {
    return repositoryPickerKeys[command.kind];
  }
  if (command.kind === 'refresh') {
    return `${command.target.repositoryId}:refresh`;
  }
  return `${targetKey}:${command.kind}`;
}

export function applyCommandReply(
  command: WorkbenchCommand,
  reply: WorkbenchCommandReply,
  targetKey: string,
  preserveFeedback: boolean,
  ctx: CommandReplyContext,
): boolean {
  const {
    latestState,
    backend,
    dispatch,
    notify,
    isEditingCommitInput,
    latestLocalKeepRequestByRepo,
  } = ctx;
  const commandLocale = command.locale ?? latestState.current.locale;
  const wtMessages = getMessages(commandLocale).workbench;

  if (command.kind === 'selectModel' || command.kind === 'deleteModel' || command.kind === 'deleteProviderConnection') {
    if (reply && typeof reply === 'object' && 'models' in reply && 'connections' in reply) {
      dispatch({
        type: 'catalogSynced',
        connections: reply.connections,
        models: reply.models,
        activeModelId: reply.activeModelId,
      });
    }
    return true;
  }

  if (command.kind === 'startAction' || command.kind === 'runRecovery') {
    if (reply && typeof reply === 'object' && 'kind' in reply && reply.kind === 'action') {
      const isPullRebase = command.kind === 'runRecovery' && command.action.kind === 'pullRebase';
      const isCustomAction = reply.session.profile === 'customAction' || reply.session.profile === 'assistance';
      const suppressExpand = isEditingCommitInput() || latestState.current.windowPrefs.compactMode;
      const expandDock = !suppressExpand
        && !reply.session.autoCollapse
        && (
          (isPullRebase && reply.session.status !== 'idle')
          || (isCustomAction && reply.session.status === 'done' && Boolean(reply.session.message))
          || (isCustomAction && (
            reply.session.status === 'conflict'
            || reply.session.status === 'pushFailed'
            || reply.session.status === 'needsDecision'
          ))
        );
      dispatch({ type: 'actionSettled', reply, expandDock, suppressExpand });
      if (isPullRebase) {
        if (reply.session.status === 'idle') {
          const syncedRemote = reply.repositorySnapshot?.worktrees.find((item) => item.worktreeId === command.target.worktreeId)?.remote;
          const currentMessages = getMessages(latestState.current.locale).workbench;
          notify(
            syncedRemote?.kind === 'tracked'
              ? currentMessages.pullRebaseTrackedDone(syncedRemote.branch)
              : currentMessages.pullRebaseDone,
            targetKey,
            { tone: 'success' },
          );
        } else {
          notify('', targetKey);
        }
      } else if (isCustomAction) {
        if (reply.session.status === 'cancelled') {
          notify(getMessages(latestState.current.locale).actions.actionCancelledNotice, targetKey, { tone: 'info' });
        } else {
          notify('', targetKey);
        }
      }
    }
    return true;
  }

  if (command.kind === 'openFile') {
    if (!reply || !('kind' in reply) || reply.kind !== 'openFile' || reply.requestId !== command.requestId) {
      throw new Error(wtMessages.openFileMismatchError);
    }
    const shortName = editors.find((item) => item.id === reply.editor)?.short ?? reply.editor;
    const fileName = splitPath(reply.filePath).name;
    notify(
      getMessages(latestState.current.locale).workbench.openedInEditor(shortName, reply.action, fileName, reply.line),
      targetKey,
      { tone: 'success' },
    );
    return true;
  }

  if (command.kind === 'setLocalKeep') {
    if (!reply || !('kind' in reply) || reply.kind !== 'localKeep' || reply.requestId !== command.requestId) {
      throw new Error(getMessages(commandLocale).desktop.localKeepReplyMismatch);
    }
    if (latestLocalKeepRequestByRepo.current[command.target.repositoryId] === command.requestId) {
      dispatch({ type: 'repositoryLocalKeepFinished', repositoryId: command.target.repositoryId, reply });
    }
    return true;
  }

  if (command.kind === 'bindRepositoryRemote') {
    if (!reply || !('requestId' in reply) || reply.requestId !== command.requestId || !('snapshot' in reply)
      || (reply.snapshot && (reply.snapshot.repository.id !== command.target.repositoryId || reply.snapshot.repository.hasRemotes !== true))) {
      throw new Error(getMessages(commandLocale).desktop.gitReadReplyMismatch);
    }
    const text = getMessages(latestState.current.locale).remoteBinding;
    if (reply.snapshot) {
      dispatch({ type: 'repositorySnapshotsSynced', snapshots: [reply.snapshot] });
      notify(text.connected, targetKey, { tone: 'success' });
    } else {
      notify(text.savedRefresh, targetKey, { tone: 'warning' });
    }
    return true;
  }

  if (command.kind === 'switchBranch' || command.kind === 'checkoutRemoteBranch') {
    if (!reply || !('kind' in reply) || reply.kind !== 'branch' || reply.requestId !== command.requestId) {
      throw new Error(wtMessages.branchMismatchError);
    }
    dispatch({ type: 'repositoryBranchFinished', repositoryId: command.target.repositoryId, reply });
    const landedBranch = reply.snapshot.worktrees.find((tree) => tree.worktreeId === reply.snapshot.activeWorktreeId)?.branch ?? command.branch;
    const currentMessages = getMessages(latestState.current.locale).workbench;
    const checkedOutRemote = command.kind === 'checkoutRemoteBranch' && landedBranch !== command.branch;
    notify(
      checkedOutRemote
        ? currentMessages.remoteBranchCheckedOut(landedBranch, command.branch)
        : currentMessages.branchSwitched(landedBranch),
      reply.snapshot.activeWorktreeId,
      { tone: 'success', shortLabel: checkedOutRemote ? currentMessages.branchCheckoutReceipt : currentMessages.branchSwitchReceipt },
    );
    return true;
  }

  if (command.kind === 'localGit') {
    if (!reply || !('kind' in reply) || reply.kind !== 'localGit' || reply.requestId !== command.requestId) {
      throw new Error(getMessages(commandLocale).desktop.branchReplyMismatch);
    }
    dispatch({ type: 'repositoryBranchFinished', repositoryId: command.target.repositoryId, reply });
    const copy = getMessages(latestState.current.locale).localGit;
    if (reply.outcome === 'mergePending') {
      notify('', targetKey);
      return true;
    }
    const op = command.operation;
    if (isAutomaticFetch(command)) return true;
    const message = reply.outcome === 'alreadyMerged' ? copy.alreadyMerged
      : op.kind === 'createBranch' ? copy.branchCreated(op.name)
      : op.kind === 'deleteBranch' ? copy.branchDeleted(op.tip.name)
      : op.kind === 'createWorktree' ? copy.worktreeCreated
      : op.kind === 'removeWorktree' ? copy.worktreeRemoved
      : op.kind === 'fetchRemote' ? copy.fetchedRemote(op.remote)
      : op.kind === 'abortMerge' ? copy.mergeAborted : copy.merged;
    notify(message, reply.snapshot.activeWorktreeId, { tone: 'success', shortLabel: message });
    return true;
  }

  if (isRepositoryPickerCommand(command) || command.kind === 'refresh') {
    const readKey = command.kind === 'refresh' ? command.target.repositoryId : 'open';
    if (!reply || ('kind' in reply && reply.kind !== undefined) || !('requestId' in reply) || reply.requestId !== command.requestId) {
      throw new Error(wtMessages.readMismatchError);
    }
    const previousTree = latestState.current.worktrees.find((item) => item.worktreeId === targetKey);
    dispatch({ type: 'repositoryReadFinished', key: readKey, reply });
    if (isRepositoryPickerCommand(command)) {
      const { snapshot } = reply;
      if (snapshot) {
        notify('', WORKBENCH_NOTICE_KEY);
        // A re-added repository can reuse the same worktree IDs, but not their previous notices.
        if (!latestState.current.repositories.some((repo) => repo.id === snapshot.repository.id)) {
          for (const tree of snapshot.worktrees) notify('', tree.worktreeId);
        }
        if (!preserveFeedback) notify('', targetKey);
      }
    } else {
      if (!preserveFeedback) notify('', targetKey);
      const sessionStatus = previousTree?.sessionStatus;
      const readTree = reply.snapshot?.worktrees.find((tree) => tree.worktreeId === command.target.worktreeId);
      if (readTree && !readTree.readError && readTree.gitMetadataId === previousTree?.gitMetadataId
        && previousTree?.repositoryId === command.target.repositoryId && previousTree.sessionId === command.target.sessionId
        && sessionStatus && ['waitingManual', 'conflict', 'pushFailed'].includes(sessionStatus)) {
        void backend.reconcileSession?.(
          command.target,
          latestState.current.locale,
          previousTree?.activeRun?.runId,
        ).catch(() => {});
      }
    }
  }

  return true;
}

export function applyCommandError(
  command: WorkbenchCommand,
  error: unknown,
  targetKey: string,
  ctx: CommandErrorContext,
) {
  const { latestState, backend, dispatch, notify, triggerRefresh } = ctx;
  const message = error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : getMessages(latestState.current.locale).workbench.genericOperationFailed;

  if (command.kind === 'startAction') {
    dispatch({
      type: 'actionStartFailed',
      worktreeId: command.target.worktreeId,
      runId: command.requestId,
      message,
    });
  }
  if (command.kind === 'runRecovery' && command.action.kind === 'pullRebase') {
    if (backend.repositoryReadsAvailable) triggerRefresh(command.target);
    const t = getMessages(latestState.current.locale);
    dispatch({ type: 'operationFailed', target: command.target, requestId: command.requestId, message,
      operation: t.header.pullAndRebase, title: t.workbench.pullRebaseFailed,
      expandDock: !ctx.isEditingCommitInput() && !latestState.current.windowPrefs.compactMode });
    notify('', targetKey);
    return;
  }
  if (command.kind === 'switchBranch' || command.kind === 'checkoutRemoteBranch') {
    dispatch({ type: 'repositoryBranchFailed', repositoryId: command.target.repositoryId, requestId: command.requestId });
    if (backend.repositoryReadsAvailable) {
      triggerRefresh(command.target);
    }
    notify(message, targetKey, {
      tone: 'warning',
      title: getMessages(latestState.current.locale).workbench.branchSwitchIncomplete,
    });
    return;
  }
  if (command.kind === 'localGit') {
    dispatch({ type: 'repositoryBranchFailed', repositoryId: command.target.repositoryId, requestId: command.requestId });
    if (backend.repositoryReadsAvailable) triggerRefresh(command.target);
    if (!isAutomaticFetch(command) && !ctx.showInlineError) {
      notify(message, targetKey, { tone: 'warning', title: getMessages(latestState.current.locale).localGit.failure });
    }
    return;
  }
  if (command.kind === 'setLocalKeep' && backend.repositoryReadsAvailable) {
    triggerRefresh(command.target);
  }
  if (command.kind === 'refresh') {
    const native = isDesktopCommandError(error) ? error : undefined;
    dispatch({
      type: 'repositoryReadFailed', key: command.target.repositoryId, requestId: command.requestId,
      failure: {
        target: command.target,
        issue: native?.code === 'repoNotInitialized' ? { kind: 'notInitialized' } : { kind: 'readFailed', detail: message },
        readSequence: native?.readSequence,
      },
    });
    return; // The worktree state presents this error, not a second footer notice.
  }
  if (isRepositoryPickerCommand(command)) {
    dispatch({ type: 'repositoryReadFailed', key: 'open', requestId: command.requestId });
  }
  const modelRelatedCommand = [
    'startAction',
    'runRecovery',
    'selectModel',
    'deleteModel',
    'deleteProviderConnection',
  ].includes(command.kind);
  notify(message, targetKey, modelRelatedCommand && isModelCommandError(error));
}
