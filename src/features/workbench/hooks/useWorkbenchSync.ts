import { useEffect, useEffectEvent, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { ActionProgressEvent } from '../../../../shared/custom-action-protocol';
import type { TrayMainWindowAction } from '../../../../shared/tray-protocol';
import {
  subscribeTrayMainAction,
  subscribeTraySnapshotsSynced,
  syncTrayContext,
} from '../../../desktop/tray';
import { normalizeFullWindowSize, type WindowController } from '../../../desktop/window';
import { getMessages } from '../../../i18n';
import type { useWorkbenchCommands } from './useWorkbenchCommands';
import { activationFetchRequest, type ActivationRead } from '../state/branchManagement';
import type { ActionService, WorkspaceService } from '../services';
import { WorkbenchSaves } from '../state/workbenchSaves';
import { useWorkbenchAutosave } from './useWorkbenchAutosave';
import {
  orderedMessages,
  targetOf,
  type CompactExpandTarget,
  type WorkbenchState,
  type WorkbenchSurface,
  type Worktree,
} from '../state/workbench';
import type { NoticeFeedback, WorkbenchDispatch } from '../types';
import { pendingRepositoryPicker } from './commandHandlers';

interface UseWorkbenchSyncParams {
  state: WorkbenchState;
  latestState: MutableRefObject<WorkbenchState>;
  worktree: Worktree | undefined;
  hydrated: boolean;
  setHydrated: Dispatch<SetStateAction<boolean>>;
  initialState: WorkbenchState | undefined;
  backend: WorkspaceService;
  subscribe: ActionService['subscribe'];
  repositoryReadsAvailable: boolean;
  activationFetchBlocked: boolean;
  windowController: WindowController;
  dispatch: WorkbenchDispatch;
  setFeedback: Dispatch<SetStateAction<NoticeFeedback>>;
  inFlight: MutableRefObject<Set<string>>;
  pinInFlight: MutableRefObject<boolean>;
  desiredCompactHeightRef: MutableRefObject<number>;
  activeSurfaceRef: MutableRefObject<WorkbenchSurface>;
  isEditingCommitInput: () => boolean;
  execute: ReturnType<typeof useWorkbenchCommands>['execute'];
  openSettingsFromWorkbench: (focusModels?: boolean) => void;
  openSettingsFromCompact: (options?: { focusModels?: boolean; drawerWasOpen?: boolean }) => Promise<void>;
  clearWorkbenchSettingsSession: () => void;
  onClearOverlays: () => void;
  expandFromCompact: (target?: CompactExpandTarget | 'addModel') => Promise<void>;
}

// macOS can send both visibility and focus events for the same return to the app.
const ACTIVATION_FETCH_INTERVAL_MS = 10_000;

export function useWorkbenchSync({
  state,
  latestState,
  worktree,
  hydrated,
  setHydrated,
  initialState,
  backend,
  subscribe,
  repositoryReadsAvailable,
  activationFetchBlocked,
  windowController,
  dispatch,
  setFeedback,
  inFlight,
  pinInFlight,
  desiredCompactHeightRef,
  activeSurfaceRef,
  isEditingCommitInput,
  execute,
  openSettingsFromWorkbench,
  openSettingsFromCompact,
  clearWorkbenchSettingsSession,
  onClearOverlays,
  expandFromCompact,
}: UseWorkbenchSyncParams) {
  const previousSessionStatusRef = useRef<Record<string, Worktree['sessionStatus']> | null>(null);
  const writer = useRef<WorkbenchSaves | null>(initialState || !backend.loadWorkbenchState ? new WorkbenchSaves() : null);
  useWorkbenchAutosave({ state, latestState, hydrated, backend, writer, setFeedback });
  const trayActionHandlerRef = useRef<(action: TrayMainWindowAction) => void>(() => {});

  const isEditingRef = useRef(isEditingCommitInput);
  isEditingRef.current = isEditingCommitInput;

  useEffect(
    () => subscribe?.((event) => {
      const suppressExpand = event.type === 'actionProgress'
        && (isEditingRef.current() || latestState.current.windowPrefs.compactMode);
      dispatch({ type: 'event', event, ...(suppressExpand ? { suppressExpand: true } : {}) });
    }),
    [subscribe, dispatch, latestState],
  );

  useEffect(() => {
    if (initialState || !backend.loadWorkbenchState) return;
    let mounted = true;
    let waiting: ActionProgressEvent[] | undefined = [];
    const resume = (progress: ActionProgressEvent) => {
      if (!mounted) return;
      if (waiting) { waiting.push(progress); return; }
      dispatch({
        type: 'event',
        event: { type: 'actionProgress', progress, expectedRunId: progress.session.runId },
        suppressExpand: isEditingRef.current() || latestState.current.windowPrefs.compactMode,
      });
    };
    // StrictMode may dispose the first mount before it has connected. Do not let
    // that discarded mount take over the native writer or event channel.
    void Promise.resolve().then(() => mounted ? backend.loadWorkbenchState!(resume) : undefined).then(async (restored) => {
      if (!mounted || !restored) return;
      let effectiveRestored = restored;
      if (windowController.isDesktopWindow) {
        if (restored.windowPreferences && !latestState.current.settingsModified && !pinInFlight.current) {
          const saved = restored.windowPreferences;
          const targetPos = saved.compactMode ? saved.compactPosition : saved.fullPosition;
          try {
            const applied = await windowController.applyWindowMode({
              pinned: saved.pinned,
              compactMode: saved.compactMode,
              compactHeight: desiredCompactHeightRef.current,
              fullSize: normalizeFullWindowSize(saved.fullSize),
              placement: targetPos ? 'restorePosition' : 'anchorTopLeft',
              targetPosition: targetPos,
              instant: true,
              locale: restored.locale ?? latestState.current.locale,
            });
            effectiveRestored = {
              ...restored,
              windowPreferences: {
                ...saved,
                pinned: applied.pinned,
                fullSize: normalizeFullWindowSize(saved.fullSize),
                ...(saved.compactMode
                  ? { compactPosition: applied.position }
                  : { fullPosition: applied.position }),
              },
            };
          } catch {
            // Ignore window restore failure so repository/model hydration still completes cleanly.
          }
        }
      }
      if (!mounted) return;
      writer.current = new WorkbenchSaves(restored.writerId);
      dispatch({ type: 'workbenchHydrated', restored: effectiveRestored });
      const buffered = waiting;
      waiting = undefined;
      buffered?.forEach(resume);
      if (restored.warning) {
        const key = restored.activeWorktreeId ?? restored.snapshots[0]?.activeWorktreeId ?? 'empty';
        setFeedback((previous) => ({ ...previous, [key]: { text: restored.warning! } }));
      }
      if (windowController.isDesktopWindow && !restored.windowPreferences && !latestState.current.settingsModified && !pinInFlight.current) {
        try {
          const snap = await windowController.readSnapshot();
          if (mounted && snap && !latestState.current.settingsModified && !pinInFlight.current) {
            dispatch({
              type: 'windowSnapshotSynced',
              pinned: snap.pinned,
              size: normalizeFullWindowSize(snap.size),
              position: snap.position,
            });
          }
        } catch {
          if (mounted) {
            setFeedback((previous) => ({
              ...previous,
              [latestState.current.activeWorktreeId ?? 'empty']: { text: getMessages(latestState.current.locale).workbench.readPinFailedFallback },
            }));
          }
        }
      }
      if (!mounted) return;
      setHydrated(true);
      if (!restored.writerId || !restored.repositoryOrder?.length || !backend.finishWorkbenchRestore) return;
      const writerId = restored.writerId;
      const batch = await backend.finishWorkbenchRestore(writerId, restored.locale ?? latestState.current.locale)
        .catch((error: unknown) => ({
          writerId, snapshots: [], actionSessions: [],
          warning: error instanceof Error ? error.message : getMessages(latestState.current.locale).workbench.loadStateFailedFallback,
        }));
      if (!mounted || batch.writerId !== writerId) return;
      dispatch({ type: 'workbenchRepositoriesRestored', batch });
      if (batch.warning) {
        const key = latestState.current.activeWorktreeId ?? 'empty';
        setFeedback((previous) => previous[key] ? previous : { ...previous, [key]: { text: batch.warning! } });
      }
    }).catch((error: unknown) => {
      if (!mounted) return;
      const message = error instanceof Error ? error.message : getMessages(latestState.current.locale).workbench.loadStateFailedFallback;
      setFeedback((previous) => ({ ...previous, empty: { text: message } }));
      setHydrated(true);
    });
    return () => { mounted = false; writer.current = null; };
  }, [backend, desiredCompactHeightRef, dispatch, initialState, latestState, pinInFlight, setFeedback, setHydrated, windowController]);

  useEffect(() => {
    if (!hydrated) return;
    const nextMap: Record<string, Worktree['sessionStatus']> = {};
    for (const tree of state.worktrees) {
      nextMap[tree.worktreeId] = tree.sessionStatus;
    }
    const previousMap = previousSessionStatusRef.current;
    previousSessionStatusRef.current = nextMap;
    if (!previousMap) return;

    const notifCatalog = getMessages(state.locale).compact.notifications;
    for (const tree of state.worktrees) {
      const prevStatus = previousMap[tree.worktreeId];
      if (prevStatus === tree.sessionStatus) continue;
      if (tree.sessionStatus !== 'needsDecision' && tree.sessionStatus !== 'pushFailed' && tree.sessionStatus !== 'conflict') {
        continue;
      }
      const title = tree.sessionStatus === 'conflict'
        ? notifCatalog.conflictTitle
        : tree.sessionStatus === 'pushFailed'
          ? notifCatalog.pushFailedTitle
          : notifCatalog.needsDecisionTitle;
      const topMessage = orderedMessages(tree.messages)[0];
      const body = topMessage?.title || notifCatalog.fallbackBody(tree.branch);
      void windowController.notifyBackgroundAttention({ title, body });
    }
  }, [hydrated, state.locale, state.worktrees, windowController]);

  const [activationRead, setActivationRead] = useState<ActivationRead>();
  const lastFetch = useRef<{ key: string; at: number } | undefined>(undefined);
  const canFetch = (id: string) => hydrated && !activationFetchBlocked && !pendingRepositoryPicker(inFlight.current)
    && !['write', 'action', 'pull'].some((kind) => inFlight.current.has(`${id}:${kind}`));
  const refreshOnReturn = useEffectEvent((tree: Worktree) => {
    if (!repositoryReadsAvailable || pendingRepositoryPicker(inFlight.current)) return;
    const target = targetOf(tree);
    const checkUpstream = canFetch(target.repositoryId);
    void execute({ kind: 'refresh', target, requestId: crypto.randomUUID(), locale: state.locale }, true, {
      onReply(reply) {
        if (checkUpstream && reply && 'snapshot' in reply && reply.snapshot?.repository.id === target.repositoryId
          && reply.snapshot.activeWorktreeId === target.worktreeId) {
          setActivationRead({ ...target, gitMetadataId: tree.gitMetadataId, readSequence: reply.snapshot.readSequence });
        }
      },
    });
  });

  // Wait for the accepted local snapshot: an IDE edit can change the branch token,
  // the upstream and the selected scope while the window is away.
  const fetchOnReturn = useEffectEvent((read: ActivationRead) => {
    if (!canFetch(read.repositoryId) || document.visibilityState !== 'visible') return;
    const request = activationFetchRequest(state, read, crypto.randomUUID());
    if (!request) return;
    const key = JSON.stringify([read.repositoryId, read.gitMetadataId, request.operation.upstream]);
    const at = performance.now();
    if (lastFetch.current?.key === key && at - lastFetch.current.at < ACTIVATION_FETCH_INTERVAL_MS) return;
    lastFetch.current = { key, at };
    void execute({ kind: 'localGit', ...request }, true);
  });
  useEffect(() => {
    if (activationRead) fetchOnReturn(activationRead);
  }, [activationRead]);

  const hasActiveWorktree = Boolean(worktree?.worktreeId);
  useEffect(() => {
    if (!repositoryReadsAvailable || !hasActiveWorktree) return;
    let wasHidden = document.visibilityState === 'hidden';
    const refresh = () => {
      const live = latestState.current;
      const activeTree = live.worktrees.find((tree) => tree.worktreeId === live.activeWorktreeId);
      if (activeTree && document.visibilityState === 'visible') refreshOnReturn(activeTree);
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        wasHidden = true;
        return;
      }
      if (document.visibilityState === 'visible' && wasHidden) {
        wasHidden = false;
        refresh();
      }
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [repositoryReadsAvailable, hasActiveWorktree, latestState]);

  // Rust is the authoritative source of Tray state; only push lightweight UI context changes.
  useEffect(() => {
    if (!hydrated || initialState || !windowController.isDesktopWindow) return;
    void syncTrayContext({
      locale: state.locale,
      activeWorktreeId: state.activeWorktreeId,
    }).catch(() => {});
  }, [hydrated, initialState, state.activeWorktreeId, state.locale, windowController.isDesktopWindow]);

  trayActionHandlerRef.current = (action) => {
    if (action.kind === 'openSettings') {
      if (activeSurfaceRef.current === 'compact') {
        void openSettingsFromCompact({ focusModels: false });
      } else {
        openSettingsFromWorkbench(false);
      }
      return;
    }
    if (action.kind === 'focusWorktree') {
      const targetTree = latestState.current.worktrees.find((tree) => tree.worktreeId === action.worktreeId);
      if (!targetTree) return;
      clearWorkbenchSettingsSession();
      onClearOverlays();
      dispatch({ type: 'switch', worktreeId: targetTree.worktreeId, expand: action.openDock || undefined });
      if (action.openDock && activeSurfaceRef.current === 'compact') {
        void expandFromCompact('dock');
      }
      refreshOnReturn(targetTree);
    }
  };

  useEffect(() => {
    if (!windowController.isDesktopWindow || initialState) return;
    const unsubSnapshots = subscribeTraySnapshotsSynced((snapshots) => {
      if (snapshots.length > 0) {
        dispatch({ type: 'repositorySnapshotsSynced', snapshots });
      }
    });
    const unsubAction = subscribeTrayMainAction((action) => {
      trayActionHandlerRef.current(action);
    });
    return () => {
      unsubSnapshots();
      unsubAction();
    };
  }, [dispatch, initialState, windowController.isDesktopWindow]);
}
