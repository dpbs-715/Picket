import { useRef, useState, type MutableRefObject } from 'react';
import {
  BUILTIN_CPUSH_ACTION_ID,
  type CustomActionConfig,
  type SessionRecoveryAction,
} from '../../../../shared/custom-action-protocol';
import type { GitBranchAction } from '../../../../shared/git-branch-protocol';
import type { CommitLanguage } from '../../../../shared/language-protocol';
import type { MessageUserResponse } from '../../../../shared/message-user-protocol';
import { getMessages } from '../../../i18n';
import type { ModelConfiguration } from '../../settings/modelProviders';
import { isRepositoryPickerCommand, type WorkbenchCommand } from '../commands';
import { executeCommand, type CommandServices } from '../services';
import { fetchRemoteRequest } from '../state/branchManagement';
import {
  computeSyncCustomActionAcrossRepos,
  isActiveSession,
  targetOf,
  type Change,
  type EditorId,
  type Message,
  type WorkbenchState,
  type Worktree,
} from '../state/workbench';
import type { NotifyFn, WorkbenchDispatch } from '../types';
import { applyCommandError, applyCommandReply, commandInFlightKey, pendingRepositoryPicker, type CommandObservers } from './commandHandlers';

interface UseWorkbenchCommandsParams {
  state: WorkbenchState;
  latestState: MutableRefObject<WorkbenchState>;
  worktree: Worktree | undefined;
  model: ModelConfiguration | undefined;
  activeEditor: EditorId;
  activeCommitLanguage: CommitLanguage;
  activeCustomAction: CustomActionConfig | undefined;
  selected: Change[];
  promptText: string;
  compactMode: boolean;
  viewKey: string;
  backend: CommandServices;
  dispatch: WorkbenchDispatch;
  notify: NotifyFn;
  isEditingCommitInput: () => boolean;
  openConfigureModel: () => void;
  openConfigureModelFromCompact: () => void;
  expandFromCompact: (target?: 'dock') => Promise<void>;
}

export function useWorkbenchCommands({
  state,
  latestState,
  worktree,
  model,
  activeEditor,
  activeCommitLanguage,
  activeCustomAction,
  selected,
  promptText,
  compactMode,
  viewKey,
  backend,
  dispatch,
  notify,
  isEditingCommitInput,
  openConfigureModel,
  openConfigureModelFromCompact,
  expandFromCompact,
}: UseWorkbenchCommandsParams) {
  const [pending, setPending] = useState<string[]>([]);
  const inFlight = useRef(new Set<string>());
  const latestLocalKeepRequestByRepo = useRef<Record<string, string>>({});
  const t = getMessages(state.locale);

  async function execute(command: WorkbenchCommand, preserveFeedback = false, observers?: CommandObservers): Promise<boolean> {
    const targetKey = 'target' in command ? command.target.worktreeId : viewKey;
    const key = commandInFlightKey(command, targetKey);
    const picksRepository = isRepositoryPickerCommand(command);
    if (inFlight.current.has(key) || (picksRepository && pendingRepositoryPicker(inFlight.current))) return false;
    inFlight.current.add(key);
    setPending([...inFlight.current]);

    if (picksRepository || command.kind === 'refresh') {
      const readKey = command.kind === 'refresh' ? command.target.repositoryId : 'open';
      dispatch({ type: 'repositoryReadStarted', key: readKey, requestId: command.requestId });
    }
    if (command.kind === 'switchBranch' || command.kind === 'checkoutRemoteBranch' || command.kind === 'localGit') {
      dispatch({
        type: 'repositoryBranchStarted', repositoryId: command.target.repositoryId, requestId: command.requestId,
        fetching: command.kind === 'localGit' && (command.operation.kind === 'fetchRemote' || command.operation.kind === 'fetchUpstream'),
        background: command.kind === 'localGit' && command.operation.kind === 'fetchUpstream',
      });
    }

    try {
      const reply = await executeCommand(backend, command);
      const accepted = applyCommandReply(command, reply, targetKey, preserveFeedback, {
        latestState,
        backend: backend.actions,
        dispatch,
        notify,
        isEditingCommitInput,
        latestLocalKeepRequestByRepo,
      });
      if (accepted) observers?.onReply?.(reply);
      return accepted;
    } catch (error) {
      observers?.onReject?.(error);
      if (observers?.onReject && command.kind !== 'refresh' && command.kind !== 'localGit') return false;
      applyCommandError(command, error, targetKey, {
        showInlineError: !!observers?.onReject,
        latestState,
        backend: backend.repositories,
        dispatch,
        notify,
        triggerRefresh: (target) => {
          void execute({ kind: 'refresh', target, requestId: crypto.randomUUID(), locale: latestState.current.locale }, true);
        },
      });
      return false;
    } finally {
      inFlight.current.delete(key);
      setPending([...inFlight.current]);
    }
  }

  function switchWorktree(worktreeId: string, expand?: boolean) {
    dispatch({ type: 'switch', worktreeId, expand });
    const next = state.worktrees.find((tree) => tree.worktreeId === worktreeId);
    if (backend.repositories.repositoryReadsAvailable && next) {
      void execute({ kind: 'refresh', target: targetOf(next), requestId: crypto.randomUUID(), locale: state.locale });
    }
  }

  async function checkoutBranch(kind: GitBranchAction, branch: string): Promise<boolean> {
    if (!worktree) return false;
    return execute({
      kind, branch, branchToken: worktree.branchToken ?? '',
      target: targetOf(worktree), requestId: crypto.randomUUID(), locale: state.locale,
    });
  }

  function fetchRemote(remote: string) {
    if (!worktree) return;
    const request = fetchRemoteRequest(latestState.current, worktree, remote, crypto.randomUUID());
    if (!request) {
      notify(t.localGit.stale, worktree.worktreeId, { tone: 'warning' });
      return;
    }
    void execute({ kind: 'localGit', ...request });
  }

  function pullRebase() {
    if (!worktree) return;
    void execute({
      kind: 'runRecovery', action: { kind: 'pullRebase' },
      target: targetOf(worktree), requestId: crypto.randomUUID(), locale: state.locale,
      ...(model ? { modelId: model.id } : {}),
    });
  }

  function setLocalKeep(paths: string[], keep: boolean) {
    if (!worktree || !paths.length) return;
    const target = targetOf(worktree);
    dispatch({ type: 'localKeepUpdated', repositoryId: worktree.repositoryId, paths, keep });
    if (backend.repositories.repositoryReadsAvailable) {
      const requestId = crypto.randomUUID();
      latestLocalKeepRequestByRepo.current[worktree.repositoryId] = requestId;
      void execute(
        {
          kind: 'setLocalKeep',
          target,
          requestId,
          paths,
          keep,
          locale: state.locale,
        },
        true,
      );
    }
  }

  function openFile(fileId: string, line?: number) {
    if (worktree) {
      void execute({
        kind: 'openFile',
        target: targetOf(worktree),
        requestId: crypto.randomUUID(),
        fileId,
        editor: activeEditor,
        line,
        locale: state.locale,
      });
    }
  }

  function openRepoPath(path: string, line?: number) {
    if (!worktree || !path.trim()) return;
    const matchedFile = worktree.files.find((file) => file.path === path);
    void execute({
      kind: 'openFile',
      target: targetOf(worktree),
      requestId: crypto.randomUUID(),
      ...(matchedFile && line === undefined ? { fileId: matchedFile.id } : { path }),
      editor: activeEditor,
      line,
      locale: state.locale,
    });
  }

  function resolveSessionRecoveryAction(
    message: Message,
    answer: { optionId?: string; text?: string },
  ): SessionRecoveryAction | undefined {
    const run = worktree?.activeRun;
    if (!run || run.pendingCallId) return undefined;
    if (answer.optionId) return message.options?.find((option) => option.id === answer.optionId)?.recoveryAction;
    const text = answer.text?.trim();
    if (!text) return undefined;
    if (run.activity?.kind === 'needsDecision' && run.activity.decision === 'chooseUpstream') {
      return { kind: 'setUpstreamFreeText', text };
    }
    if (worktree?.sessionStatus === 'conflict' && message.kind === 'conflict' && message.options?.length) {
      return { kind: 'agentConflictMerge', instruction: text };
    }
    return undefined;
  }

  function launchCustomAction(
    action: CustomActionConfig,
    options?: { followUpPrompt?: string; resumeFromRunId?: string; forceExpandDock?: boolean },
  ) {
    if (!worktree || !model || worktree.readError) return;
    if (inFlight.current.has(`${worktree.repositoryId}:action`)) return;
    const requestId = crypto.randomUUID();
    const target = targetOf(worktree);
    const fileIds = selected.map((file) => file.id);
    const selections = selected.length > 0 && selected.every((file) => !!file.commitToken)
      ? selected.map((file) => ({ fileId: file.id, commitToken: file.commitToken! }))
      : undefined;
    const expandDock = options?.forceExpandDock ?? (!isEditingCommitInput() && !compactMode);
    const followUp = !!options?.followUpPrompt;
    dispatch({
      type: 'actionStarted',
      followUp,
      worktreeId: worktree.worktreeId,
      profile: 'customAction',
      runId: requestId,
      actionId: action.id,
      actionLabel: action.label,
      frozenTarget: target,
      frozenFileIds: fileIds,
      modelId: model.id,
      expandDock,
    });
    void execute({
      kind: 'startAction',
      profile: 'customAction',
      target,
      requestId,
      action,
      fileIds,
      selections,
      modelId: model.id,
      extraPrompt: followUp ? '' : promptText,
      ...(options?.followUpPrompt ? { followUpPrompt: options.followUpPrompt } : {}),
      ...(options?.resumeFromRunId ? { resumeFromRunId: options.resumeFromRunId } : {}),
      locale: state.locale,
      commitLanguage: activeCommitLanguage,
    });
  }

  function followUpCustomAction(message: Message, text: string): boolean {
    const trimmed = text.trim();
    const customRun = worktree?.activeRun?.profile === 'customAction' ? worktree.activeRun : undefined;
    if (!worktree || !trimmed || !customRun) return false;
    if (!model) {
      if (compactMode) {
        openConfigureModelFromCompact();
      } else {
        openConfigureModel();
      }
      return false;
    }
    if (worktree.readError) return false;
    const savedAction = state.repositorySettings[worktree.repositoryId]?.customActions?.find(
      (item) => item.id === customRun.actionId,
    );
    const targetAction: CustomActionConfig = savedAction ?? {
      id: customRun.actionId,
      label: customRun.actionLabel,
      prompt: trimmed,
    };
    dispatch({ type: 'reply', worktreeId: worktree.worktreeId, messageId: message.id, text: '' });
    launchCustomAction(targetAction, {
      followUpPrompt: trimmed,
      resumeFromRunId: customRun.runId,
      forceExpandDock: !compactMode,
    });
    return true;
  }

  function primary() {
    if (!model && (!worktree || !isActiveSession(worktree))) {
      if (compactMode) {
        openConfigureModelFromCompact();
      } else {
        openConfigureModel();
      }
      return;
    }
    if (!worktree) return;
    if (isActiveSession(worktree)) {
      if (compactMode) {
        void expandFromCompact('dock');
      } else {
        dispatch({ type: 'dock', worktreeId: worktree.worktreeId, expanded: true });
      }
      return;
    }
    if (worktree.mergeInProgress) {
      notify(t.localGit.mergePaused, viewKey, { tone: 'warning' });
      return;
    }
    if (activeCustomAction) {
      launchCustomAction(activeCustomAction);
      return;
    }
    if (inFlight.current.has(`${worktree.repositoryId}:action`)) return;
    if (worktree.detached) {
      notify(t.workbench.detachedPrimaryBlocked, viewKey, { tone: 'warning' });
      return;
    }
    if (model && selected.length && !worktree.readError) {
      const requestId = crypto.randomUUID();
      const target = targetOf(worktree);
      const fileIds = selected.map((file) => file.id);
      const selections = selected.every((file) => !!file.commitToken)
        ? selected.map((file) => ({ fileId: file.id, commitToken: file.commitToken! }))
        : undefined;
      const expandDock = !isEditingCommitInput() && !compactMode;
      dispatch({
        type: 'actionStarted',
        worktreeId: worktree.worktreeId,
        profile: 'cpush',
        runId: requestId,
        actionId: BUILTIN_CPUSH_ACTION_ID,
        actionLabel: 'C-Push',
        frozenTarget: target,
        frozenFileIds: fileIds,
        modelId: model.id,
        expandDock,
      });
      void execute({
        kind: 'startAction',
        profile: 'cpush',
        target,
        requestId,
        fileIds,
        selections,
        modelId: model.id,
        extraPrompt: promptText,
        locale: state.locale,
        commitLanguage: activeCommitLanguage,
      });
    }
  }

  async function respond(
    message: Message,
    answer: { optionId?: string; text?: string; questionnaireResponse?: MessageUserResponse },
  ): Promise<boolean> {
    if (!worktree) return false;
    const id = worktree.worktreeId;
    const livePendingRunId = worktree.activeRun?.pendingCallId ? worktree.activeRun.runId : undefined;
    const livePendingCallId = worktree.activeRun?.pendingCallId;
    if (livePendingRunId && livePendingCallId && answer.questionnaireResponse && backend.actions.respondActionQuestion) {
      const respKey = `${id}:respondActionQuestion`;
      if (inFlight.current.has(respKey)) return false;
      inFlight.current.add(respKey);
      setPending([...inFlight.current]);
      try {
        const accepted = await backend.actions.respondActionQuestion({
          requestId: crypto.randomUUID(),
          runId: livePendingRunId,
          callId: livePendingCallId,
          response: answer.questionnaireResponse,
          locale: state.locale,
        });
        return Boolean(accepted);
      } catch (error) {
        const errText = error instanceof Error ? error.message : t.workbench.genericOperationFailed;
        notify(errText, id);
        return false;
      } finally {
        inFlight.current.delete(respKey);
        setPending([...inFlight.current]);
      }
    }
    const activeRun = worktree.activeRun;
    const target = activeRun?.frozenTarget ?? targetOf(worktree);
    const runId = activeRun?.runId;
    const recoveryAction = resolveSessionRecoveryAction(message, answer);
    if (!recoveryAction || (worktree.readError?.kind === 'notInitialized' && recoveryAction.kind !== 'dismissSession')) return false;
    const accepted = await execute({
      kind: 'runRecovery',
      target,
      requestId: crypto.randomUUID(),
      ...(runId ? { runId } : {}),
      messageId: message.id,
      action: recoveryAction,
      ...(model ? { modelId: model.id } : {}),
      locale: state.locale,
    });
    if (accepted) {
      dispatch({ type: 'reply', worktreeId: id, messageId: message.id, text: '' });
    }
    return accepted;
  }

  async function cancelActiveCustomAction(): Promise<boolean> {
    const run = worktree?.activeRun;
    if (worktree?.sessionStatus !== 'running' || run?.activity?.kind !== 'running' || !run.activity.canCancel || !backend.actions.cancelAction) return false;
    const runId = run.runId;
    try {
      await backend.actions.cancelAction(runId);
      return true;
    } catch (error) {
      const errText = error instanceof Error ? error.message : t.workbench.genericOperationFailed;
      notify(errText, viewKey, { tone: 'error' });
      return false;
    }
  }

  function syncActionToAllRepos(action: CustomActionConfig, overwrite: boolean) {
    const repoId = worktree?.repositoryId;
    if (!repoId) return { added: 0, updated: 0, skipped: 0 };
    const { result } = computeSyncCustomActionAcrossRepos(latestState.current, repoId, action, overwrite);
    if (result.added > 0 || result.updated > 0) {
      dispatch({
        type: 'syncCustomActionToAllRepos',
        sourceRepositoryId: repoId,
        action,
        overwrite,
      });
    }
    return result;
  }

  async function selectModel(id: string) {
    if (await execute({ kind: 'selectModel', modelId: id, locale: state.locale })) {
      dispatch({ type: 'modelSelected', modelId: id });
    }
  }

  async function deleteModel(id: string) {
    if (await execute({ kind: 'deleteModel', modelId: id, locale: state.locale })) {
      dispatch({ type: 'modelDeleted', modelId: id });
    }
  }

  async function deleteProviderConnection(connectionId: string) {
    if (await execute({ kind: 'deleteProviderConnection', connectionId, locale: state.locale })) {
      dispatch({ type: 'providerDeleted', connectionId });
    }
  }

  return {
    pending,
    inFlight,
    execute,
    switchWorktree,
    checkoutBranch,
    fetchRemote,
    pullRebase,
    setLocalKeep,
    openFile,
    openRepoPath,
    primary,
    followUpCustomAction,
    respond,
    cancelActiveCustomAction,
    syncActionToAllRepos,
    selectModel,
    deleteModel,
    deleteProviderConnection,
  };
}
