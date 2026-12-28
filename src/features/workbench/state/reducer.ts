import { WINDOW_DIMENSIONS } from '../../../../shared/workbench-persistence-protocol';
import { getMessages } from '../../../i18n/messages';
import { recordRepositoryVisit, recordWorktreeVisit } from './navigationUsage';
import { isCustomActionWorkbenchAction, reduceCustomAction } from './reducerCustomActions';
import { isRunCommandWorkbenchAction, reduceRunCommands } from './reducerRunCommands';
import { receiveEvent, updateWorktreeSelection } from './reducerEvents';
import { removeRepositoryFromWorkbench } from './repositoryRemoval';
import { finishWorkbenchRestore } from './restoreRepositories';
import {
  applyLocalKeepUpdate,
  finishActionCommand,
  finishRepositoryBranch,
  finishRepositoryLocalKeep,
  finishRepositoryRead,
  hydrateWorkbench,
  mergeSnapshot,
  receiveActionProgress,
} from './repositories';
import {
  changeSelection,
  effectiveCommitLanguageFor,
  effectiveEditorFor,
  isActiveSession,
  isPromptLocked,
  localKeepPathsFor,
  reusablePrompt,
} from './selectors';
import type { Message, WorkbenchAction, WorkbenchState, Worktree } from './types';

function reduceWorktreeLocal(worktree: Worktree, action: WorkbenchAction): Worktree {
  switch (action.type) {
    case 'select': {
      const { byId, selectedIdSet } = changeSelection(worktree);
      if (!byId.has(action.fileId)) return worktree;
      const selectedIds = selectedIdSet.has(action.fileId)
        ? worktree.selectedIds.filter((id) => id !== action.fileId)
        : [...worktree.selectedIds, action.fileId];
      return updateWorktreeSelection(worktree, selectedIds);
    }
    case 'selectAll': {
      const { normal, selectedIdSet, selectAll } = changeSelection(worktree);
      if (selectAll.action === 'disabled') return worktree;
      if (selectAll.action === 'clear') return updateWorktreeSelection(worktree, []);
      const selectedIds = new Set(selectedIdSet);
      for (const file of normal) selectedIds.add(file.id);
      return updateWorktreeSelection(worktree, [...selectedIds]);
    }
    case 'selectFiles': {
      const { byId, selectedIdSet } = changeSelection(worktree);
      const targetIds = new Set(action.fileIds.filter((id) => byId.has(id)));
      if (!targetIds.size) return worktree;
      const missing = [...targetIds].filter((id) => !selectedIdSet.has(id));
      const selectedIds = missing.length
        ? [...worktree.selectedIds, ...missing]
        : worktree.selectedIds.filter((id) => !targetIds.has(id));
      return updateWorktreeSelection(worktree, selectedIds);
    }
    case 'prompt':
    case 'clearPrompt':
      if (isPromptLocked(worktree)) return worktree;
      return { ...worktree, prompt: { text: action.type === 'prompt' ? action.text : '', revision: worktree.prompt.revision + 1 } };
    case 'reusePrompt': {
      const text = reusablePrompt(worktree);
      if (!text || worktree.activeRun?.runId !== action.runId) return worktree;
      return { ...worktree, prompt: { text, revision: worktree.prompt.revision + 1 }, dockExpanded: false };
    }
    case 'dock':
      return { ...worktree, dockExpanded: action.expanded };
    case 'dismissMessage': {
      const nextMessages = worktree.messages.filter((message) => message.id !== action.messageId);
      const nextReplies = { ...worktree.replies };
      delete nextReplies[action.messageId];
      const stillHasDone = nextMessages.some((message) => message.kind === 'done');
      const nextSessionStatus = worktree.sessionStatus === 'done' && !stillHasDone
        ? 'idle'
        : worktree.sessionStatus;
      return {
        ...worktree,
        messages: nextMessages,
        replies: nextReplies,
        sessionStatus: nextSessionStatus,
        activeRun: nextSessionStatus === 'idle' ? undefined : worktree.activeRun,
        closedRunId: nextSessionStatus === 'idle' ? worktree.activeRun?.runId ?? worktree.closedRunId : worktree.closedRunId,
        dockExpanded: false,
      };
    }
    case 'reply':
      return { ...worktree, replies: { ...worktree.replies, [action.messageId]: action.text } };
    default:
      return worktree;
  }
}

export function workbenchReducer(state: WorkbenchState, action: WorkbenchAction): WorkbenchState {
  if (action.type === 'workbenchHydrated') return hydrateWorkbench(state, action.restored);
  if (action.type === 'workbenchRepositoriesRestored') return finishWorkbenchRestore(state, action.batch);
  if (action.type === 'repositoryRemoved') return removeRepositoryFromWorkbench(state, action.repositoryId);
  if (action.type === 'completedHistoryRemoved') {
    const removed = new Set(action.runIds);
    return {
      ...state,
      worktrees: state.worktrees.map((tree) => {
        const runId = tree.activeRun?.runId;
        if (!runId || tree.sessionStatus !== 'done' || !removed.has(runId)) return tree;
        const replies = { ...tree.replies };
        for (const message of tree.messages) delete replies[message.id];
        return { ...tree, sessionStatus: 'idle', activeRun: undefined, closedRunId: runId, messages: [], replies, dockExpanded: false };
      }),
    };
  }
  if (action.type === 'repositoryCloneOpened') {
    const focus = action.focusAtRevision === state.navigationRevision;
    const next = mergeSnapshot(state, action.snapshot, focus);
    return focus && next.activeWorktreeId === action.snapshot.activeWorktreeId
      ? recordRepositoryVisit({ ...next, navigationRevision: state.navigationRevision + 1 }, action.snapshot.repository.id)
      : next;
  }
  if (action.type === 'repositorySnapshotsSynced') {
    // A tray read can finish after a repository has been removed. Only an explicit open may add it back.
    return action.snapshots.reduce((acc, snap) => {
      const repository = acc.repositories.find((item) => item.id === snap.repository.id);
      return repository && (repository.readSequence ?? -1) < snap.readSequence ? mergeSnapshot(acc, snap, false) : acc;
    }, state);
  }
  if (action.type === 'event' && action.event.type === 'actionProgress') {
    return receiveActionProgress(
      state,
      action.event.progress,
      Boolean(action.suppressExpand),
      action.event.expectedRunId,
    );
  }
  if (isCustomActionWorkbenchAction(action)) return reduceCustomAction(state, action);
  if (isRunCommandWorkbenchAction(action)) return reduceRunCommands(state, action);

  if (action.type === 'actionStarted') {
    const t = getMessages(state.locale).workbench;
    const isCPush = action.profile === 'cpush';
    return {
      ...state,
      worktrees: state.worktrees.map((tree) => {
        if (tree.worktreeId !== action.worktreeId || isActiveSession(tree)) return tree;
        const progressMsg: Message = {
          id: `progress-${action.runId}`,
          kind: 'progress',
          title: isCPush ? t.cPushInitialTitle : action.actionLabel,
          description: isCPush ? t.cPushInitialDescription : t.actionPreparing,
          ...(isCPush ? { scope: t.cPushInitialScope(action.frozenFileIds.length) } : {}),
        };
        return {
          ...tree,
          sessionStatus: 'running',
          dockExpanded: action.expandDock ? true : tree.dockExpanded,
          messages: [progressMsg],
          activeRun: {
            profile: action.profile,
            activity: { kind: 'running', phase: isCPush ? 'planning' : 'executing', canCancel: true },
            runId: action.runId,
            actionId: action.actionId,
            actionLabel: action.actionLabel,
            frozenTarget: action.frozenTarget,
            frozenFileIds: action.frozenFileIds,
            promptRevisionAtStart: action.followUp || action.profile === 'assistance' ? undefined : tree.prompt.revision,
            modelId: action.modelId,
            timeline: isCPush
              ? [
                  { state: 'done', label: t.cPushTimelineFrozen(action.frozenFileIds.length) },
                  { state: 'active', label: t.cPushTimelinePlanning },
                ]
              : [{ state: 'active', label: action.actionLabel }],
            qaLog: [],
            commits: [],
            links: [],
            canRetryRemaining: false,
          },
        };
      }),
    };
  }
  if (action.type === 'operationFailed') {
    const { target, requestId, title, operation } = action;
    return {
      ...state,
      worktrees: state.worktrees.map((tree): Worktree => {
        if (tree.worktreeId !== target.worktreeId || tree.repositoryId !== target.repositoryId
          || tree.sessionId !== target.sessionId || isActiveSession(tree)) return tree;
        return {
          ...tree, sessionStatus: 'idle', activeRun: undefined, closedRunId: requestId,
          dockExpanded: action.expandDock && tree.worktreeId === state.activeWorktreeId,
          messages: [{ id: requestId, kind: 'error', title, description: action.message, scope: tree.branch,
            assistance: { operation, branch: tree.branch, upstream: tree.remote.kind === 'tracked' ? tree.remote.branch : undefined } }],
        };
      }),
    };
  }
  if (action.type === 'actionSettled') {
    return finishActionCommand(state, action.reply, action.expandDock, Boolean(action.suppressExpand));
  }
  if (action.type === 'actionStartFailed') {
    return {
      ...state,
      worktrees: state.worktrees.map((tree) => {
        if (
          tree.worktreeId !== action.worktreeId
          || tree.activeRun?.runId !== action.runId
          || tree.sessionStatus !== 'running'
          || (tree.activeRun.profile === 'cpush' && tree.activeRun.commits.length > 0)
        ) {
          return tree;
        }
        const errorMsg: Message | undefined = (tree.activeRun.profile === 'customAction' || tree.activeRun.profile === 'assistance' || tree.activeRun.extraPrompt) && action.message
          ? {
              id: `error-${action.runId}`,
              kind: 'error',
              title: tree.activeRun.actionLabel,
              description: action.message,
            }
          : undefined;
        return {
          ...tree,
          sessionStatus: 'idle',
          closedRunId: action.runId,
          dockExpanded: !!errorMsg && tree.dockExpanded && !(tree.activeRun.promptRevisionAtStart !== undefined && tree.prompt.text),
          messages: errorMsg ? [errorMsg] : [],
          activeRun: errorMsg
            ? {
                ...tree.activeRun,
                promptRevisionAtStart: undefined,
                pendingCallId: undefined,
              }
            : undefined,
        };
      }),
    };
  }
  if (action.type === 'repositoryBranchStarted') {
    // Background fetch owns the write slot, never navigation or focus.
    const navigationRevision = action.background ? undefined : state.navigationRevision + 1;
    return {
      ...state,
      navigationRevision: navigationRevision ?? state.navigationRevision,
      repositoryBranches: {
        ...state.repositoryBranches,
        [action.repositoryId]: { requestId: action.requestId, navigationRevision, fetching: !!action.fetching },
      },
    };
  }
  if (action.type === 'repositoryBranchFinished') return finishRepositoryBranch(state, action.repositoryId, action.reply);
  if (action.type === 'repositoryBranchFailed') {
    if (state.repositoryBranches?.[action.repositoryId]?.requestId !== action.requestId) return state;
    const repositoryBranches = { ...state.repositoryBranches };
    delete repositoryBranches[action.repositoryId];
    return { ...state, repositoryBranches };
  }
  if (action.type === 'repositoryReadStarted') {
    const navigationRevision = state.navigationRevision + (action.key === 'open' ? 1 : 0);
    const previousReadSequence = state.repositories.find((repo) => repo.id === action.key)?.readSequence;
    return { ...state, navigationRevision, repositoryReads: { ...state.repositoryReads, [action.key]: { requestId: action.requestId, navigationRevision, previousReadSequence } } };
  }
  if (action.type === 'repositoryReadFinished') return finishRepositoryRead(state, action.key, action.reply);
  if (action.type === 'repositoryReadFailed') {
    const request = state.repositoryReads[action.key];
    if (request?.requestId !== action.requestId) return state;
    const repositoryReads = { ...state.repositoryReads };
    delete repositoryReads[action.key];
    const next = { ...state, repositoryReads };
    if (!action.failure) return next;
    const { target, issue, readSequence } = action.failure;
    const lastSnapshot = state.repositories.find((repo) => repo.id === target.repositoryId)?.readSequence;
    if (readSequence === undefined ? lastSnapshot !== request.previousReadSequence : readSequence <= (lastSnapshot ?? -1)) return next;
    return {
      ...next,
      worktrees: state.worktrees.map((tree) => tree.worktreeId === target.worktreeId
        && tree.repositoryId === target.repositoryId && tree.sessionId === target.sessionId
        && (tree.readIssueSequence === undefined || (readSequence !== undefined && readSequence > tree.readIssueSequence))
        ? { ...tree, readError: issue, readIssueSequence: readSequence }
        : tree),
    };
  }
  if (action.type === 'localKeepUpdated') {
    return applyLocalKeepUpdate(state, action.repositoryId, action.paths, action.keep);
  }
  if (action.type === 'repositoryLocalKeepFinished') {
    return finishRepositoryLocalKeep(state, action.repositoryId, action.reply);
  }
  if (action.type === 'locale') {
    return { ...state, locale: action.locale, settingsModified: true };
  }
  if (action.type === 'theme') {
    return { ...state, theme: action.theme, settingsModified: true };
  }
  if (action.type === 'liquidGlass') {
    return { ...state, liquidGlass: action.enabled };
  }
  if (action.type === 'windowPreferencesUpdated') {
    return {
      ...state,
      windowPrefs: {
        ...action.preferences,
        ...(action.preferences.fullSize ? { fullSize: { ...action.preferences.fullSize } } : {}),
        ...(action.preferences.fullPosition ? { fullPosition: { ...action.preferences.fullPosition } } : {}),
        ...(action.preferences.compactPosition ? { compactPosition: { ...action.preferences.compactPosition } } : {}),
      },
      settingsModified: true,
    };
  }
  if (action.type === 'windowSnapshotSynced') {
    if (state.settingsModified || state.windowPrefs.compactMode || state.windowPrefs.fullPosition) {
      return state;
    }
    return {
      ...state,
      windowPrefs: {
        ...state.windowPrefs,
        pinned: action.pinned,
        fullPosition: { ...action.position },
        fullSize: { ...action.size },
      },
    };
  }
  if (action.type === 'windowGeometryObserved') {
    if (state.windowPrefs.compactMode) {
      const prev = state.windowPrefs.compactPosition;
      if (prev && prev.x === action.position.x && prev.y === action.position.y) return state;
      return {
        ...state,
        windowPrefs: {
          ...state.windowPrefs,
          compactPosition: { ...action.position },
        },
        settingsModified: true,
      };
    }
    const validFullSize = action.size.width >= WINDOW_DIMENSIONS.minFullWidth
      && action.size.height >= WINDOW_DIMENSIONS.minFullHeight;
    const nextSize = validFullSize ? { ...action.size } : state.windowPrefs.fullSize;
    const prevPos = state.windowPrefs.fullPosition;
    const prevSize = state.windowPrefs.fullSize;
    if (
      prevPos?.x === action.position.x
      && prevPos?.y === action.position.y
      && prevSize?.width === nextSize?.width
      && prevSize?.height === nextSize?.height
    ) {
      return state;
    }
    return {
      ...state,
      windowPrefs: {
        ...state.windowPrefs,
        fullPosition: { ...action.position },
        ...(nextSize ? { fullSize: nextSize } : {}),
      },
      settingsModified: true,
    };
  }
  if (action.type === 'editor') {
    const unavailableEditors = state.unavailableEditors && new Map(state.unavailableEditors);
    unavailableEditors?.delete(null);
    if (action.repositoryId) {
      unavailableEditors?.delete(action.repositoryId);
      const prev = state.repositorySettings[action.repositoryId];
      const keepPaths = localKeepPathsFor(state, action.repositoryId);
      return {
        ...state,
        editor: action.editor,
        unavailableEditors,
        repositorySettings: {
          ...state.repositorySettings,
          [action.repositoryId]: {
            editor: action.editor,
            commitLanguage: effectiveCommitLanguageFor(state, action.repositoryId),
            ...(keepPaths.length ? { localKeepPaths: keepPaths } : {}),
            ...(prev?.customActions?.length ? { customActions: prev.customActions } : {}),
            ...(prev?.activeActionId ? { activeActionId: prev.activeActionId } : {}),
            ...(prev?.runCommands?.length ? { runCommands: prev.runCommands } : {}),
            ...(prev?.runSharedEnv?.length ? { runSharedEnv: prev.runSharedEnv } : {}),
          },
        },
        settingsModified: true,
      };
    }
    return { ...state, editor: action.editor, unavailableEditors, settingsModified: true };
  }
  if (action.type === 'commitLanguage') {
    if (action.repositoryId) {
      const prev = state.repositorySettings[action.repositoryId];
      const keepPaths = localKeepPathsFor(state, action.repositoryId);
      return {
        ...state,
        repositorySettings: {
          ...state.repositorySettings,
          [action.repositoryId]: {
            editor: effectiveEditorFor(state, action.repositoryId),
            commitLanguage: action.commitLanguage,
            ...(keepPaths.length ? { localKeepPaths: keepPaths } : {}),
            ...(prev?.customActions?.length ? { customActions: prev.customActions } : {}),
            ...(prev?.activeActionId ? { activeActionId: prev.activeActionId } : {}),
            ...(prev?.runCommands?.length ? { runCommands: prev.runCommands } : {}),
            ...(prev?.runSharedEnv?.length ? { runSharedEnv: prev.runSharedEnv } : {}),
          },
        },
        settingsModified: true,
      };
    }
    return { ...state, defaultCommitLanguage: action.commitLanguage, settingsModified: true };
  }
  if (action.type === 'catalogSynced') {
    return {
      ...state,
      connections: action.connections,
      models: action.models,
      activeModelId: action.activeModelId,
    };
  }
  if (action.type === 'providerKeyHintSynced') {
    return {
      ...state,
      connections: state.connections.map((conn) =>
        conn.id === action.connectionId ? { ...conn, keyHint: action.keyHint } : conn,
      ),
    };
  }
  if (action.type === 'modelSelected') {
    return state.models.some((model) => model.id === action.modelId)
      ? { ...state, activeModelId: action.modelId }
      : state;
  }
  if (action.type === 'modelDeleted') {
    const models = state.models.filter((model) => model.id !== action.modelId);
    return { ...state, models, activeModelId: state.activeModelId === action.modelId ? models[0]?.id ?? null : state.activeModelId };
  }
  if (action.type === 'providerDeleted') {
    const connections = state.connections.filter((conn) => conn.id !== action.connectionId);
    const models = state.models.filter((model) => model.connectionId !== action.connectionId);
    const activeModelId = models.some((model) => model.id === state.activeModelId)
      ? state.activeModelId
      : models[0]?.id ?? null;
    return { ...state, connections, models, activeModelId };
  }
  if (action.type === 'switch') {
    const destination = state.worktrees.find((worktree) => worktree.worktreeId === action.worktreeId);
    if (!destination) return state;
    return {
      ...recordWorktreeVisit(state, destination),
      activeWorktreeId: action.worktreeId,
      navigationRevision: state.navigationRevision + 1,
      worktrees: state.worktrees.map((worktree) => worktree.worktreeId === action.worktreeId && action.expand
        ? { ...worktree, dockExpanded: true }
        : worktree),
    };
  }
  if (action.type === 'reusePrompt' && state.activeWorktreeId !== action.worktreeId) return state;
  if ((action.type === 'prompt' || action.type === 'clearPrompt') && action.worktreeId === null) {
    return { ...state, emptyPrompt: action.type === 'prompt' ? action.text : '' };
  }

  return {
    ...state,
    worktrees: state.worktrees.map((worktree) => {
      if (action.type === 'event') {
        return receiveEvent(worktree, action.event, new Set(localKeepPathsFor(state, worktree.repositoryId)));
      }
      if (worktree.worktreeId !== action.worktreeId) return worktree;
      return reduceWorktreeLocal(worktree, action);
    }),
  };
}
