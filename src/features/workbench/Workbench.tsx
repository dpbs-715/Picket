import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { AppTheme } from '../../../shared/theme-protocol';
import { desktopWindowController, type WindowController } from '../../desktop/window';
import { getMessages, I18nProvider } from '../../i18n';
import { MotionRoot } from '../../ui/motion';
import { OverlayPortalContext } from '../../ui/overlayPortal';
import { useResolvedTheme } from '../../ui/theme';
import { browserServices } from './browserServices';
import type { WorkbenchServices } from './services';
import { RunServicesPanel } from '../runner/RunServicesPanel';
import { ActionContextStrip } from './components/ActionContextStrip';
import { ActionFooter } from './components/ActionFooter';
import { BranchManagementDock } from './components/BranchManagementDock';
import { ChangesPanel } from './components/ChangesPanel';
import { CompactBar } from './components/CompactBar';
import { ContextHeader, type WorkbenchMainView } from './components/ContextHeader';
import { MessageDock } from './components/MessageDock';
import { OperationNoticeBar } from './components/OperationNoticeBar';
import { RepositoryCloneDock } from './components/RepositoryCloneDock';
import { WorkbenchOverlays } from './components/WorkbenchOverlays';
import { pendingRepositoryPicker } from './hooks/commandHandlers';
import { useDockResize } from './hooks/useDockResize';
import { useMainViewMotion } from './hooks/useMainViewMotion';
import { useNoticeFeedback } from './hooks/useNoticeFeedback';
import { useOpenActionLink } from './hooks/useOpenActionLink';
import { useOpenGitHistory } from './hooks/useOpenGitHistory';
import { useRepositoryClone } from './hooks/useRepositoryClone';
import { useRepositoryMenuActions } from './hooks/useRepositoryMenuActions';
import { useRemoteBinding } from './hooks/useRemoteBinding';
import { useRunProcesses } from './hooks/useRunProcesses';
import { useSettingsServices } from './hooks/useSettingsServices';
import { useWindowMode } from './hooks/useWindowMode';
import { useRemoteRefresh } from './hooks/useRemoteRefresh';
import { useWorkbenchCommands } from './hooks/useWorkbenchCommands';
import { useBranchManagementDock } from './hooks/useBranchManagementDock';
import type { BranchManagementIntent } from './state/branchManagement';
import { useWorkbenchSync } from './hooks/useWorkbenchSync';
import { compareRunCommandsByUsage } from './state/navigationUsage';
import {
  activeCustomActionFor,
  changeSelection,
  customActionsFor,
  editors,
  effectiveCommitLanguageFor,
  effectiveEditorFor,
  emptyWorkbench,
  isActiveSession,
  isPromptLocked,
  runCommandsFor,
  runSharedEnvFor,
  targetOf,
  workbenchReducer,
  type WorkbenchState,
} from './state/workbench';
import { WORKBENCH_NOTICE_KEY, type ActionOverlayItem, type ModelOverlayState, type RepositoryPickerControls, type RunOverlayState } from './types';
import '../../ui/shadcn/shared/floating-glass.css';
import './workbench.css';
import './workbench-glass.css';

interface Props {
  initialState?: WorkbenchState;
  backend?: WorkbenchServices;
  windowController?: WindowController;
}

export function Workbench({
  initialState,
  backend = browserServices,
  windowController = desktopWindowController,
}: Props) {
  const [state, dispatch] = useReducer(workbenchReducer, initialState, (initial) => initial ?? emptyWorkbench());
  const latestState = useRef(state);
  latestState.current = state;

  const [modelOverlay, setModelOverlay] = useState<ModelOverlayState>({ kind: 'closed' });
  const [actionStack, setActionStack] = useState<ActionOverlayItem[]>([]);
  const [runOverlay, setRunOverlay] = useState<RunOverlayState>({ kind: 'closed' });
  const [activeMainView, setActiveMainView] = useState<WorkbenchMainView>('git');
  const [promptOpen, setPromptOpen] = useState(false);
  const promptPanelId = useId();
  const { repositories, actions, workspace } = backend;
  const [hydrated, setHydrated] = useState(() => !!initialState || !workspace.loadWorkbenchState);

  const workbenchRef = useRef<HTMLElement>(null);
  const workbenchContentRef = useRef<HTMLDivElement>(null);
  const lowerWorkspaceRef = useRef<HTMLElement>(null);
  const contextStripRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const promptFocusRequestedRef = useRef(false);
  const prevPromptViewKeyRef = useRef<string | null>(null);
  const prevPromptTextRef = useRef('');

  const t = getMessages(state.locale);
  const modelOverlayOpen = modelOverlay.kind !== 'closed';
  const actionOverlayOpen = actionStack.length > 0;
  const runOverlayOpen = runOverlay.kind !== 'closed';

  const worktree = state.worktrees.find((tree) => tree.worktreeId === state.activeWorktreeId);
  const repository = state.repositories.find((item) => item.id === worktree?.repositoryId);
  const viewKey = worktree?.worktreeId ?? 'empty';
  const promptText = worktree ? worktree.prompt.text : state.emptyPrompt;
  const promptLocked = isPromptLocked(worktree);
  const pendingDraft = promptLocked && worktree?.activeRun?.promptRevisionAtStart !== undefined;
  const showPromptBox = (!promptLocked || pendingDraft) && (promptOpen || promptText.length > 0);

  useLayoutEffect(() => {
    if ((promptLocked && !pendingDraft) || (prevPromptViewKeyRef.current !== null && prevPromptViewKeyRef.current !== viewKey)) {
      prevPromptViewKeyRef.current = viewKey;
      prevPromptTextRef.current = promptText;
      setPromptOpen(false);
      return;
    }
    prevPromptViewKeyRef.current = viewKey;
    if (prevPromptTextRef.current.length > 0 && promptText.length === 0) {
      const focused = typeof document !== 'undefined' && document.activeElement === textareaRef.current;
      if (!focused) {
        setPromptOpen(false);
      }
    }
    prevPromptTextRef.current = promptText;
  }, [pendingDraft, promptLocked, promptText, viewKey]);

  function handleTogglePrompt() {
    if (promptLocked) return;
    if (hasExpandedDock) {
      repositoryClone.hide();
      remoteBinding.closeManual();
      localGit.hide();
      if (worktree) dispatch({ type: 'dock', worktreeId: worktree.worktreeId, expanded: false });
      promptFocusRequestedRef.current = true;
      setPromptOpen(true);
      return;
    }
    if (showPromptBox && !promptText) {
      setPromptOpen(false);
    } else {
      promptFocusRequestedRef.current = true;
      setPromptOpen(true);
      textareaRef.current?.focus();
    }
  }

  const model = state.models.find((item) => item.id === state.activeModelId);
  const activeEditor = effectiveEditorFor(state, worktree?.repositoryId);
  const activeCommitLanguage = effectiveCommitLanguageFor(state, worktree?.repositoryId);
  const activeRepoCustomActions = customActionsFor(state, worktree?.repositoryId);
  const activeCustomAction = activeCustomActionFor(state, worktree?.repositoryId);
  const activeRepoRunCommands = runCommandsFor(state, worktree?.repositoryId);
  const runCommandUsage = state.navigationUsage.find((entry) => entry.repositoryId === worktree?.repositoryId)?.runCommands;
  const compareRunCommandUsage = useMemo(() => compareRunCommandsByUsage(runCommandUsage), [runCommandUsage]);
  const activeRepoRunSharedEnv = runSharedEnvFor(state, worktree?.repositoryId);
  const editor = editors.find((item) => item.id === activeEditor) ?? editors[0];
  const editorShort = state.installedEditors?.length === 0 ? 'IDE' : editor.short;
  const { selected } = changeSelection(worktree);

  const { setFeedback, activeNotice, setNoticePaused, dismissActiveNotice, notify } = useNoticeFeedback(viewKey);
  const actionLink = useOpenActionLink(actions.openActionLink, worktree?.activeRun, state.locale, notify);
  const gitHistory = useOpenGitHistory(repositories.openGitHistoryWindow, worktree, activeEditor, state.locale, notify);
  const repositoryMenuActions = useRepositoryMenuActions(repositories, dispatch, notify);

  function clearTransientOverlays() {
    setModelOverlay({ kind: 'closed' });
    setActionStack([]);
    setRunOverlay({ kind: 'closed' });
    remoteBinding.closeManual();
    repositoryClone.hide();
    localGit.hide();
  }

  function isEditingCommitInput(): boolean {
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (!active) return false;
    if (active === textareaRef.current) return true;
    return !!contextStripRef.current && contextStripRef.current.contains(active) && active.tagName === 'TEXTAREA';
  }

  const windowMode = useWindowMode({
    state,
    latestState,
    worktree,
    hydrated,
    initialState,
    backendHasLoadState: Boolean(workspace.loadWorkbenchState),
    windowController,
    dispatch,
    notify,
    setModelOverlay,
    onClearOverlays: clearTransientOverlays,
  });

  const commands = useWorkbenchCommands({
    state,
    latestState,
    worktree,
    model,
    activeEditor,
    activeCommitLanguage,
    activeCustomAction,
    selected,
    promptText,
    compactMode: windowMode.compactMode,
    viewKey,
    backend,
    dispatch,
    notify,
    isEditingCommitInput,
    openConfigureModel: windowMode.openConfigureModel,
    openConfigureModelFromCompact: windowMode.openConfigureModelFromCompact,
    expandFromCompact: windowMode.expandFromCompact,
  });

  const localGit = useBranchManagementDock({ backend: repositories, state, latestState, worktree, execute: commands.execute });
  const localGitPicking = localGit.panel?.phase === 'picking';

  const services = useSettingsServices({
    updates: backend.updates, skills: backend.skills, desktop: windowController.isDesktopWindow,
    hydrated,
    initialState,
    settingsOpen: windowMode.settingsOpen,
    latestState,
  });

  const runner = useRunProcesses({
    backend: backend.runner,
    showPreviews: activeMainView === 'run' && windowMode.presentation.mountWorkbenchContent,
    state,
    worktree,
    notify,
    dispatch,
  });

  const remoteRefresh = useRemoteRefresh({
    state, latestState, repository, worktree, commands, dispatch, notify,
    ready: hydrated && !!repositories.repositoryReadsAvailable,
    blocked: localGitPicking || localGit.expanded || windowMode.pinBusy || repositoryMenuActions?.removal?.kind === 'removing',
  });
  useWorkbenchSync({
    state,
    latestState,
    hydrated,
    setHydrated,
    initialState,
    backend: workspace, subscribe: actions.subscribe,
    focusFromTray: remoteRefresh.focusFromTray,
    windowController,
    dispatch,
    setFeedback,
    pinInFlight: windowMode.pinInFlight,
    desiredCompactHeightRef: windowMode.desiredCompactHeightRef,
    activeSurfaceRef: windowMode.activeSurfaceRef,
    isEditingCommitInput,
    openSettingsFromWorkbench: windowMode.openSettingsFromWorkbench,
    openSettingsFromCompact: windowMode.openSettingsFromCompact,
    clearWorkbenchSettingsSession: windowMode.clearWorkbenchSettingsSession,
    onClearOverlays: clearTransientOverlays,
    expandFromCompact: windowMode.expandFromCompact,
  });

  const refreshing = !!worktree && commands.pending.includes(`${worktree.repositoryId}:refresh`);
  const repositoryClone = useRepositoryClone({
    backend: repositories.repositoryClone,
    latestState,
    pickerBlocked: () => localGitPicking || !!pendingRepositoryPicker(commands.inFlight.current) || repositoryMenuActions?.removal?.kind === 'removing',
    canFocus: () => windowMode.activeSurfaceRef.current === 'workbench' && !windowMode.pinInFlight.current
      && !windowMode.settingsOpen && !modelOverlayOpen && !actionOverlayOpen && !runOverlayOpen
      && document.visibilityState === 'visible' && document.hasFocus(),
    onOpened(snapshot, focusAtRevision) {
      dispatch({ type: 'repositoryCloneOpened', snapshot, focusAtRevision });
      if (focusAtRevision !== undefined) setActiveMainView('git');
      const copy = t.repositoryClone;
      notify(focusAtRevision === undefined ? copy.completed(snapshot.repository.name) : copy.opened(snapshot.repository.name),
        WORKBENCH_NOTICE_KEY, { tone: 'success', shortLabel: copy.receipt, showOverWorkspaceStatus: true });
    },
  });
  const resumeCloneLabel = repositoryClone.stage.kind === 'cloning' ? t.repositoryClone.viewProgress
    : repositoryClone.stage.kind === 'saved' ? t.repositoryClone.viewSaved : undefined;
  const repositoryPicker: RepositoryPickerControls = {
    pending: pendingRepositoryPicker(commands.pending),
    locked: repositoryClone.locked || localGitPicking,
    pick: (kind) => {
      if (!localGitPicking && !repositoryClone.isLocked()) void commands.execute({ kind, requestId: crypto.randomUUID(), locale: state.locale });
    },
    clone: repositories.repositoryClone ? {
      label: resumeCloneLabel ?? t.repositoryClone.menu,
      compactLabel: resumeCloneLabel ?? t.compact.cloneRepository,
      open: () => {
        if (windowMode.pinInFlight.current || !repositoryClone.open()) return;
        remoteBinding.closeManual();
        localGit.hide();
        if (windowMode.presentation.surface === 'compact') void windowMode.expandFromCompact();
      },
    } : undefined,
  };
  const branchBusy = !!worktree && commands.pending.includes(`${worktree.repositoryId}:write`);
  const pullBusy = !!worktree && commands.pending.includes(`${worktree.repositoryId}:pull`);
  const actionBusy = !!worktree && commands.pending.includes(`${worktree.repositoryId}:action`);
  const localKeepBusy = !!worktree && commands.pending.some((key) => key.startsWith(`${worktree.repositoryId}:localKeep:`));
  const gitBusyForUpdate = repositoryPicker.pending === 'createLocalRepository'
    || repositoryClone.stage.kind === 'cloning'
    || branchBusy
    || pullBusy
    || localKeepBusy
    || commands.pending.some((key) => key.endsWith(':action') || key.endsWith(':runRecovery') || key.endsWith(':pull'));
  const busy = refreshing
    || branchBusy
    || pullBusy
    || actionBusy
    || localKeepBusy
    || commands.pending.some((key) => key.startsWith(`${viewKey}:`));
  const hasLivePendingQuestion = Boolean(worktree?.activeRun?.pendingCallId);
  const dockBusy = hasLivePendingQuestion
    ? commands.pending.includes(`${worktree!.worktreeId}:respondActionQuestion`)
    : busy;
  const repoWorktrees = state.worktrees.filter((tree) => tree.repositoryId === repository?.id);
  const repoHasActiveSession = repoWorktrees.some(isActiveSession);
  const repoGitBusy = branchBusy || pullBusy || actionBusy || repoHasActiveSession;
  const syncing = pullBusy || !!worktree?.mergeInProgress;
  const gitControls = {
    repoWorktrees,
    branchDisabled: branchBusy || !!worktree?.readError || repoHasActiveSession,
    pullBusy: syncing,
    onPull: syncing || branchBusy || repoHasActiveSession ? undefined : commands.pullRebase,
    onBranch: commands.checkoutBranch,
    onFetchRemote: repoGitBusy || localGitPicking || windowMode.pinBusy ? undefined : remoteRefresh.fetchRemote,
    onBranchMenuOpen: remoteRefresh.onBranchMenuOpen,
    branchListLocalOnly: remoteRefresh.branchListLocalOnly,
    onSwitchWorktree: remoteRefresh.switchWorktree,
  };
  const bindRemoteDisabled = repoGitBusy || windowMode.pinBusy;
  const remoteBinding = useRemoteBinding({
    repository,
    worktree,
    worktrees: state.worktrees,
    navigationRevision: state.navigationRevision,
    locale: state.locale,
    repositoryReadsAvailable: !!repositories.repositoryReadsAvailable,
    manualBlocked: bindRemoteDisabled,
    execute: commands.execute,
  });
  const manualBindingOpen = remoteBinding.panel?.kind === 'bind';
  const workflowDockExpanded = manualBindingOpen || Boolean(worktree?.dockExpanded && worktree.messages.length > 0);
  const showBranchDock = !repositoryClone.visible && !!localGit.panel
    && (localGit.expanded || (!workflowDockExpanded && !!worktree && !isActiveSession(worktree)));
  const branchDockExpanded = showBranchDock && localGit.expanded;
  const hasExpandedDock = repositoryClone.visible || branchDockExpanded || workflowDockExpanded;
  const showCloneSummary = !hasExpandedDock && (repositoryClone.stage.kind === 'cloning' || repositoryClone.stage.kind === 'saved');
  const hasCollapsedDockBar = !hasExpandedDock && (showCloneSummary || showBranchDock || Boolean(worktree?.messages.length));

  useLayoutEffect(() => {
    if (!promptFocusRequestedRef.current) return;
    promptFocusRequestedRef.current = false;
    textareaRef.current?.focus();
  }, [showPromptBox, hasExpandedDock]);

  function handleBindRemote() {
    if (manualBindingOpen) {
      remoteBinding.closeManual();
      return;
    }
    if (remoteBinding.openManual()) {
      repositoryClone.hide();
      localGit.hide();
      if (windowMode.presentation.surface === 'compact') void windowMode.expandFromCompact();
    }
  }
  function handleBranchManagement(intent: BranchManagementIntent): boolean {
    if (windowMode.pinInFlight.current || !localGit.open(intent)) return false;
    repositoryClone.hide();
    remoteBinding.closeManual();
    if (windowMode.presentation.surface === 'compact') void windowMode.expandFromCompact();
    return true;
  }

  function selectFile(fileId: string) {
    if (worktree) dispatch({ type: 'select', worktreeId: worktree.worktreeId, fileId });
  }

  function selectAll() {
    if (worktree) dispatch({ type: 'selectAll', worktreeId: worktree.worktreeId });
  }

  function selectAction(actionId: string | null) {
    if (worktree) dispatch({ type: 'selectActiveAction', repositoryId: worktree.repositoryId, actionId });
  }

  function handlePrimary() {
    repositoryClone.hide();
    remoteBinding.closeManual();
    localGit.hide();
    commands.primary();
  }

  function openActionOverlayFromCompact(next: ActionOverlayItem) {
    setActionStack([next]);
    void windowMode.expandFromCompact();
  }

  function openRunOverlayFromCompact(mode: 'create' | 'discover' | 'panel') {
    setActiveMainView('run');
    if (mode !== 'panel') {
      setRunOverlay({ kind: mode });
    }
    void windowMode.expandFromCompact();
  }

  const effectiveMainView: WorkbenchMainView = worktree ? activeMainView : 'git';
  useMainViewMotion(workbenchContentRef, effectiveMainView, worktree?.worktreeId);

  const syncNativeWindowTheme = useCallback(
    (nextTheme: AppTheme) => windowController.setTheme?.(nextTheme) ?? Promise.resolve(),
    [windowController],
  );
  // Native startup already uses the saved theme. Do not replace it with the empty state's System default.
  useResolvedTheme(state.theme, hydrated ? syncNativeWindowTheme : undefined);

  useLayoutEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = state.locale === 'zh' ? 'zh-CN' : 'en';
    }
  }, [state.locale]);

  useEffect(() => {
    setNoticePaused(false);
  }, [windowMode.presentation.surface, viewKey, setNoticePaused]);

  const workbenchContentMounted = windowMode.presentation.mountWorkbenchContent
    && (hydrated || !windowController.isDesktopWindow || Boolean(initialState));
  const canMeasureDock = hasExpandedDock
    && workbenchContentMounted
    && windowMode.presentation.windowSizeMode === 'full'
    && windowMode.transitionKind !== 'collapsing';
  const {
    dockSplit,
    changesLayoutMode,
    resizingDock,
    resizeControls,
  } = useDockResize({
    hasExpandedDock,
    formKind: repositoryClone.visible ? 'repositoryClone'
      : branchDockExpanded ? localGit.panel?.intent.kind === 'newWorktree' ? 'worktreeCreation' : 'branchManagement'
        : manualBindingOpen ? 'remoteBinding' : undefined,
    canMeasureDock,
    activeMainView: effectiveMainView,
    workbenchContentRef,
    lowerWorkspaceRef,
  });

  if (!hydrated && windowController.isDesktopWindow && !initialState) {
    return <div className="workbench-hydrating" aria-busy="true" />;
  }

  const operationNotice = (
    <OperationNoticeBar
      notice={activeNotice}
      onPauseChange={setNoticePaused}
      onOpenModelSettings={() => windowMode.openSettingsFromWorkbench(true)}
      onDismiss={dismissActiveNotice}
    />
  );

  return (
    <I18nProvider locale={state.locale}>
      <MotionRoot>
        <main
          ref={workbenchRef}
          className={`workbench ${windowMode.presentation.windowSizeMode === 'compact' ? 'workbench-compact' : ''}`}
          data-surface={windowMode.presentation.surface}
          data-liquid-glass={state.liquidGlass === true ? 'window' : undefined}
          data-window-size={windowMode.presentation.windowSizeMode}
          data-window-transition={windowMode.pinBusy ? 'resizing' : 'idle'}
          data-window-transition-kind={windowMode.transitionKind}
          style={
            windowMode.transitionHeightPx !== null
              ? ({ '--window-transition-height': `${windowMode.transitionHeightPx}px` } as CSSProperties)
              : undefined
          }
          aria-label={t.workbench.ariaLabel}
        >
          {windowMode.presentation.surface === 'compact' && (
            <div className="compact-surface">
              <CompactBar
                state={state}
                repository={repository}
                repositoryMenuActions={repositoryMenuActions}
                worktree={worktree}
                hasModel={!!model}
                customActions={activeRepoCustomActions}
                activeAction={activeCustomAction}
                runCommands={activeRepoRunCommands}
                compareRunCommandUsage={compareRunCommandUsage}
                runProcesses={runner.processes}
                runBusyIds={runner.busyIds}
                activeRunCount={runner.activeCountForWorktree}
                repositoryPicker={repositoryPicker}
                {...gitControls}
                branchManagement={localGit.enabled ? handleBranchManagement : undefined}
                bindRemoteDisabled={remoteBinding.manualDisabled}
                bindRemoteAwaitingStatus={remoteBinding.manualAwaitingStatus}
                onBindRemote={remoteBinding.showManual ? handleBindRemote : undefined}
                busy={busy}
                pinned={windowMode.pinned}
                pinBusy={windowMode.pinBusy}
                hasUpdate={services.hasUpdate}
                repositoryReadsAvailable={!!repositories.repositoryReadsAvailable}
                notice={activeNotice?.text ? activeNotice : undefined}
                onSelect={selectFile}
                onSelectAll={selectAll}
                onSelectAction={selectAction}
                onNewAction={(mode) => openActionOverlayFromCompact({ kind: 'create', mode })}
                onManageActions={() => openActionOverlayFromCompact({ kind: 'manage' })}
                onStartRunCommand={(cmd) => void runner.start(cmd)}
                onStopRunCommand={runner.stop}
                onRestartRunCommand={runner.restart}
                onOpenRunLogs={(pid) => void runner.openLogs(pid)}
                onManageRunFromCompact={openRunOverlayFromCompact}
                onExpand={() => void windowMode.expandFromCompact()}
                onExpandTarget={(target) => {
                  if (target === 'changes') setActiveMainView('git');
                  void windowMode.expandFromCompact(target);
                }}
                onPin={() => void windowMode.togglePin()}
                onSettings={(drawerWasOpen) => void windowMode.openSettingsFromCompact({ focusModels: false, drawerWasOpen })}
                onPrimary={handlePrimary}
                onConfigureModel={windowMode.openConfigureModelFromCompact}
                onOpenModelSettings={(transientExpanded) => {
                  setNoticePaused(false);
                  void windowMode.openSettingsFromCompact({ focusModels: true, drawerWasOpen: transientExpanded });
                }}
                onNoticePauseChange={setNoticePaused}
                onDismissNotice={dismissActiveNotice}
                onDesiredHeightChange={windowMode.handleDesiredCompactHeight}
              />
            </div>
          )}
          {windowMode.presentation.mountWorkbenchContent && (
            <div
              ref={workbenchContentRef}
              className="workbench-content"
              inert={windowMode.settingsOpen || modelOverlayOpen || actionOverlayOpen || runOverlayOpen}
            >
              <OverlayPortalContext.Provider value={workbenchContentRef}>
                <ContextHeader
                  key={`header:${viewKey}`}
                  state={state}
                  worktree={worktree}
                  repository={repository}
                  repositoryMenuActions={repositoryMenuActions}
                  activeMainView={effectiveMainView}
                  activeRunCount={runner.activeCountForWorktree}
                  repositoryPicker={repositoryPicker}
                  {...gitControls}
                  branchManagement={localGit.enabled ? handleBranchManagement : undefined}
                  bindRemoteDisabled={remoteBinding.manualDisabled}
                  bindRemoteAwaitingStatus={remoteBinding.manualAwaitingStatus}
                  bindRemoteOpen={manualBindingOpen}
                  onBindRemote={remoteBinding.showManual ? handleBindRemote : undefined}
                  pinned={windowMode.pinned}
                  hasUpdate={services.hasUpdate}
                  pinBusy={windowMode.pinBusy}
                  onCollapse={() => void windowMode.collapseToCompact()}
                  onPin={() => void windowMode.togglePin()}
                  onSettings={() => windowMode.openSettingsFromWorkbench(false)}
                  onSelectMainView={(view) => {
                    repositoryClone.hide();
                    setActiveMainView(view);
                  }}
                />
                {effectiveMainView === 'run' && worktree ? (
                  <RunServicesPanel
                    worktreeId={worktree.worktreeId}
                    commands={activeRepoRunCommands}
                    compareCommandUsage={compareRunCommandUsage}
                    processes={runner.processes}
                    busyIds={runner.busyIds}
                    sharedEnvCount={activeRepoRunSharedEnv.length}
                    layoutMode={changesLayoutMode}
                    peekHeightPx={dockSplit.changesHeightPx}
                    resizingDock={resizingDock}
                    onStart={(cmd) => void runner.start(cmd)}
                    onStop={runner.stop}
                    onStopAll={runner.stopAll}
                    onRestart={runner.restart}
                    onOpenLogs={(pid) => void runner.openLogs(pid)}
                    onOpenUrl={(url) => void runner.openUrl(url)}
                    onEdit={(cmd) => setRunOverlay({ kind: 'edit', command: cmd })}
                    onAddManual={() => setRunOverlay({ kind: 'create' })}
                    onDiscoverWithAi={() => setRunOverlay({ kind: 'discover' })}
                    onOpenSharedEnv={() => setRunOverlay({ kind: 'sharedEnv' })}
                    onRefreshEnv={() => void runner.refreshEnv()}
                  />
                ) : (
                  <ChangesPanel
                    worktree={worktree}
                    editorShort={editorShort}
                    repositoryPicker={repositoryPicker}
                    repositoryReadsAvailable={!!repositories.repositoryReadsAvailable}
                    layoutMode={changesLayoutMode}
                    peekHeightPx={dockSplit.changesHeightPx}
                    resizingDock={resizingDock}
                    onSelect={selectFile}
                    onSelectAll={selectAll}
                    onSelectFiles={(fileIds) => { if (worktree) { dispatch({ type: 'selectFiles', worktreeId: worktree.worktreeId, fileIds }); } }}
                    localKeepBusy={localKeepBusy}
                    onSetLocalKeep={commands.setLocalKeep}
                    onOpenFile={commands.openFile}
                    onOpenGitHistory={gitHistory.open}
                    gitHistoryOpening={gitHistory.busy}
                    refreshing={refreshing}
                    onRefresh={() => { if (worktree) void commands.execute({ kind: 'refresh', target: targetOf(worktree), requestId: crypto.randomUUID(), locale: state.locale }); }}
                  />
                )}
                <section
                  ref={lowerWorkspaceRef}
                  className={`lower-workspace ${hasExpandedDock ? 'is-dock-expanded' : ''}`}
                  aria-label={t.workbench.lowerWorkspaceLabel}
                >
                  <ActionContextStrip
                    worktree={worktree}
                    viewKey={viewKey}
                    promptText={promptText}
                    promptLocked={promptLocked}
                    showPromptBox={showPromptBox}
                    promptPanelId={promptPanelId}
                    activeCustomAction={activeCustomAction}
                    inert={hasExpandedDock}
                    stripRef={contextStripRef}
                    textareaRef={textareaRef}
                    onClosePrompt={() => setPromptOpen(false)}
                    onEditAction={(action) => setActionStack([{ kind: 'edit', action }])}
                    onSelectAction={selectAction}
                    dispatch={dispatch}
                  />
                  {(repositoryClone.visible || showCloneSummary) && repositoryPicker.clone && <RepositoryCloneDock
                    {...resizeControls}
                    clone={repositoryClone}
                    onShow={repositoryPicker.clone.open}
                    focusAddress={windowMode.transitionKind === 'idle' && !windowMode.pinBusy}
                  />}
                  {showBranchDock && worktree && localGit.panel && <BranchManagementDock
                    key={localGit.panel.id} panel={localGit.panel} worktree={worktree} worktrees={state.worktrees} repository={repository}
                    stale={localGit.stale} expanded={branchDockExpanded} mayFocus={windowMode.transitionKind === 'idle' && !windowMode.pinBusy}
                    repoBusy={repoGitBusy} refreshing={refreshing} {...resizeControls}
                    onShow={() => localGit.panel && localGit.show(localGit.panel)} onCollapse={localGit.hide}
                    onDismiss={() => { if (localGit.panel) localGit.discard(localGit.panel); }}
                    onEdit={(patch) => { if (localGit.panel) localGit.edit(localGit.panel, patch); }}
                    onPickParent={() => { if (localGit.panel) void localGit.pickParent(localGit.panel); }}
                    onSubmit={(operation) => { if (localGit.panel) void localGit.submit(localGit.panel, operation); }}
                    onConfirmRecovery={(intent) => localGit.open(intent, true)} onOpenConflict={commands.openFile}
                    onRefresh={() => void commands.execute({ kind: 'refresh', target: targetOf(worktree), requestId: crypto.randomUUID(), locale: state.locale })}
                  />}
                  {worktree && (
                    <div className="worktree-message-dock" hidden={repositoryClone.visible || showBranchDock} inert={repositoryClone.visible || showBranchDock}>
                      <MessageDock
                        worktree={worktree}
                        remoteBinding={remoteBinding.panel}
                        focusRemoteAddress={!repositoryClone.visible && windowMode.transitionKind === 'idle' && !windowMode.pinBusy}
                        busy={dockBusy}
                        editorShort={editorShort}
                        {...resizeControls}
                        onExpanded={(expanded) => {
                          if (!expanded && manualBindingOpen) remoteBinding.closeManual();
                          else dispatch({ type: 'dock', worktreeId: worktree.worktreeId, expanded });
                        }}
                        onAssist={commands.assist}
                        hasModel={Boolean(model)}
                        onDismiss={(message) => {
                          const dismissTarget = worktree.activeRun?.frozenTarget ?? targetOf(worktree);
                          const dismissRunId = worktree.activeRun?.runId;
                          dispatch({ type: 'dismissMessage', worktreeId: worktree.worktreeId, messageId: message.id });
                          if (!message.assistance) void actions.dismissSessionDone?.(dismissTarget, dismissRunId, message.id, state.locale).catch(() => {});
                        }}
                        onReusePrompt={(runId) => {
                          promptFocusRequestedRef.current = true;
                          dispatch({ type: 'reusePrompt', worktreeId: worktree.worktreeId, runId });
                        }}
                        onReply={(messageId, text) => dispatch({ type: 'reply', worktreeId: worktree.worktreeId, messageId, text })}
                        onRespond={commands.respond}
                        onOpenFile={commands.openFile}
                        onOpenRepoPath={commands.openRepoPath}
                        allowPreviewLinks={!windowController.isDesktopWindow}
                        onOpenActionLink={actionLink.open}
                        openingActionLinkUrl={actionLink.openingUrl}
                        onCancelCustomAction={commands.cancelActiveCustomAction}
                        onFollowUpCustomAction={(message, text) => commands.followUpCustomAction(message, text)}
                      />
                    </div>
                  )}
                </section>
                <ActionFooter
                  key={`footer:${viewKey}`}
                  notice={operationNotice}
                  worktree={worktree}
                  connections={state.connections}
                  models={state.models}
                  activeModelId={state.activeModelId}
                  customActions={activeRepoCustomActions}
                  activeAction={activeCustomAction}
                  busy={busy}
                  promptOpen={showPromptBox && !hasExpandedDock}
                  promptPanelId={promptPanelId}
                  hasPromptText={promptText.length > 0}
                  hasPromptAbove={showPromptBox && !hasExpandedDock && !hasCollapsedDockBar}
                  onTogglePrompt={handleTogglePrompt}
                  onConfigureModel={windowMode.openConfigureModel}
                  onManageModels={() => windowMode.openSettingsFromWorkbench(true)}
                  onSelectModel={(id) => void commands.selectModel(id)}
                  onSelectAction={selectAction}
                  onNewAction={(mode) => setActionStack([{ kind: 'create', mode }])}
                  onManageActions={() => setActionStack([{ kind: 'manage' }])}
                  onPrimary={handlePrimary}
                />
              </OverlayPortalContext.Provider>
            </div>
          )}
          <OverlayPortalContext.Provider value={workbenchRef}>
            <WorkbenchOverlays
              state={state}
              backend={backend}
              presentation={windowMode.presentation}
              settingsSession={windowMode.settingsSession}
              settingsOpen={windowMode.settingsOpen}
              pinBusy={windowMode.pinBusy}
              modelOverlay={modelOverlay}
              setModelOverlay={setModelOverlay}
              actionStack={actionStack}
              setActionStack={setActionStack}
              runOverlay={runOverlay}
              setRunOverlay={setRunOverlay}
              runner={runner}
              worktree={worktree}
              repository={repository}
              activeEditor={activeEditor}
              activeCommitLanguage={activeCommitLanguage}
              activeNotice={activeNotice}
              onDismissNotice={dismissActiveNotice}
              settings={services}
              gitBusyForUpdate={gitBusyForUpdate}
              onSelectModel={commands.selectModel}
              onDeleteModel={commands.deleteModel}
              onDeleteProviderConnection={commands.deleteProviderConnection}
              onSelectAction={selectAction}
              onSyncActionToAllRepos={commands.syncActionToAllRepos}
              onCloseSettings={windowMode.closeSettings}
              dispatch={dispatch}
              notify={notify}
            />
          </OverlayPortalContext.Provider>
        </main>
      </MotionRoot>
    </I18nProvider>
  );
}
