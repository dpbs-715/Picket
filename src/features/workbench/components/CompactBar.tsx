import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CustomActionConfig } from '../../../../shared/custom-action-protocol';
import type { GitBranchAction } from '../../../../shared/git-branch-protocol';
import {
  isRunProcessActive,
  makeRunProcessId,
  type RunCommandConfig,
  type RunProcessSnapshot,
} from '../../../../shared/run-protocol';
import { WINDOW_DIMENSIONS } from '../../../../shared/workbench-persistence-protocol';
import { useI18n } from '../../../i18n';
import { Icon, IconButton, RotatingChevron, handleDragRegionDoubleClick } from '../../../ui/controls';
import { Badge } from '../../../ui/shadcn/badge';
import { Button } from '../../../ui/shadcn/button';
import { Spinner } from '../../../ui/shadcn/spinner';
import { ButtonGroup } from '../../../ui/shadcn/button-group';
import { Checkbox } from '../../../ui/shadcn/checkbox';
import { RunCommandIcon } from '../../runner/RunCommandIcon';
import { resolveRunCommandIcon } from '../../runner/runIcon';
import type { RepositoryMenuActions } from '../hooks/useRepositoryMenuActions';
import { describeRemoteStatus } from '../state/remoteStatus';
import {
  compactStatusSummary,
  isActiveSession,
  localKeepChanges,
  normalChanges,
  primaryAction,
  selectedFiles,
  selectedLocalKeepChanges,
  type CompactExpandTarget,
  type Repository,
  type WorkbenchState,
  type Worktree,
} from '../state/workbench';
import type { NoticeItem, RepositoryPickerControls } from '../types';
import { branchPickerFocusEvents, restoreBranchTriggerFocus } from './branchPickerFocus';
import { CompactBranchesDrawer } from './CompactBranchesDrawer';
import type { BranchManagementIntent } from '../state/branchManagement';
import type { BranchSection } from './BranchPickerGroup';
import {
  CompactActionsDrawer,
  CompactFilesDrawer,
  CompactProjectsDrawer,
  CompactRemoteDrawer,
  CompactRunDrawer,
  type CompactDrawer,
} from './CompactDrawers';
import { CompactNoticeDetails, CompactNoticeStatus } from './CompactOperationNotice';
import { RemoteBindingTrigger } from './RemoteBindingTrigger';
import { WindowPinButton } from './WindowPinButton';

interface Props {
  state: WorkbenchState;
  repository?: Repository;
  repositoryMenuActions?: RepositoryMenuActions;
  worktree?: Worktree;
  hasModel: boolean;
  customActions: CustomActionConfig[];
  activeAction?: CustomActionConfig;
  runCommands?: RunCommandConfig[];
  compareRunCommandUsage?(a: RunCommandConfig, b: RunCommandConfig): number;
  runProcesses?: RunProcessSnapshot[];
  runBusyIds?: string[];
  activeRunCount?: number;
  repositoryPicker: RepositoryPickerControls;
  branchBusy: boolean;
  branchManagement?(intent: BranchManagementIntent): boolean;
  pullBusy: boolean;
  bindRemoteDisabled?: boolean;
  bindRemoteAwaitingStatus?: boolean;
  busy: boolean;
  pinned: boolean;
  pinBusy: boolean;
  hasUpdate?: boolean;
  repositoryReadsAvailable: boolean;
  notice?: NoticeItem;
  onSwitchWorktree(worktreeId: string): void;
  onBranch(kind: GitBranchAction, branch: string): Promise<boolean>;
  onPull(): void;
  onBindRemote?(): void;
  onSelect(fileId: string): void;
  onSelectAll(): void;
  onSelectAction(actionId: string | null): void;
  onNewAction(mode: 'manual' | 'create'): void;
  onManageActions(): void;
  onStartRunCommand?(command: RunCommandConfig): void;
  onStopRunCommand?(process: RunProcessSnapshot): void;
  onRestartRunCommand?(command: RunCommandConfig, process: RunProcessSnapshot): void;
  onOpenRunLogs?(processId: string): void;
  onManageRunFromCompact?(mode: 'create' | 'discover' | 'panel'): void;
  onExpand(): void;
  onExpandTarget(target: CompactExpandTarget): void;
  onPin(): void;
  onSettings(drawerWasOpen?: boolean): void;
  onPrimary(): void;
  onConfigureModel(): void;
  onOpenModelSettings(transientExpanded: boolean): void;
  onNoticePauseChange?(paused: boolean): void;
  onDismissNotice(): void;
  onDesiredHeightChange?(height: number, transientExpanded: boolean): void;
}

export function CompactBar(props: Props) {
  const { locale, t } = useI18n();
  const barRef = useRef<HTMLDivElement>(null);
  const branchTriggerRef = useRef<HTMLButtonElement>(null);
  const focusBranchSearchOnOpen = useRef(false);
  const branchDrawerId = useId();
  const lastReportedHeightRef = useRef<{ height: number; transientExpanded: boolean } | null>(null);
  const [drawer, setDrawer] = useState<CompactDrawer>('none');
  const [openedNotice, setOpenedNotice] = useState<NoticeItem | null>(null);
  const noticeDetailsId = useId();
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [localKeepOpen, setLocalKeepOpen] = useState(false);
  const [expandedSections, setExpandedSections] = useState<Record<BranchSection, boolean>>({
    local: true,
    remote: false,
    worktree: false,
  });

  const { state, repository, worktree, repositoryPicker } = props;
  const repoLabel = repositoryPicker.pending === 'createLocalRepository'
    ? t.header.creatingRepository
    : repository?.name ?? (repositoryPicker.pending ? t.header.opening : t.header.openRepository);
  const missingGit = worktree?.readError?.kind === 'notInitialized';
  const branchLabel = worktree ? (worktree.detached ? t.common.detachedHead : worktree.branch) : '';
  const remoteStatus = worktree && !worktree.readError ? describeRemoteStatus(worktree, locale) : undefined;
  const trackedRemote = remoteStatus?.tracked;
  const repoWorktrees = state.worktrees.filter((tree) => tree.repositoryId === repository?.id);
  const remoteBranches = repository?.remoteBranches ?? [];
  const branchDisabled = props.branchBusy || !!worktree?.readError || repoWorktrees.some(isActiveSession);

  const canShowSelectionTrigger = !!worktree
    && !isActiveSession(worktree)
    && !worktree.readError
    && !worktree.detached
    && (worktree.files.length > 0 || !!worktree.submoduleChanges?.length);

  const priorityNotice = props.notice?.showOverWorkspaceStatus;
  // Brief receipts can appear over a read issue, but a warning must not hide the recovery entry indefinitely.
  const notice = props.notice?.text
    && (!worktree?.readError || (priorityNotice && props.notice.tone === 'success'))
    && (priorityNotice || !worktree || !isActiveSession(worktree)) ? props.notice : undefined;
  const effectiveDrawer: CompactDrawer =
    (drawer === 'notice' && (!notice || notice !== openedNotice))
    || (drawer === 'files' && !canShowSelectionTrigger)
    || (drawer === 'branches' && (!worktree || missingGit))
    || (drawer === 'remote' && !remoteStatus)
    || ((drawer === 'actions' || drawer === 'run') && !worktree)
      ? 'none'
      : drawer;

  const normalFiles = worktree ? normalChanges(worktree) : [];
  const keptFiles = worktree ? localKeepChanges(worktree) : [];
  const selectedKeptFiles = worktree ? selectedLocalKeepChanges(worktree) : [];
  const selectedList = worktree ? selectedFiles(worktree) : [];
  const selectedNormalCount = normalFiles.filter((file) => worktree?.selectedIds.includes(file.id)).length;
  const allNormalSelected = normalFiles.length > 0 && selectedNormalCount === normalFiles.length;
  const selectAllIndeterminate = selectedNormalCount > 0 && selectedNormalCount < normalFiles.length;
  const totalSelectable = normalFiles.length + selectedKeptFiles.length;

  function setSection(section: BranchSection, open: boolean) {
    setExpandedSections((previous) => ({ ...previous, [section]: open }));
  }

  const focusBranchSearch = useCallback((input: HTMLInputElement | null) => {
    if (!input || !focusBranchSearchOnOpen.current) return;
    focusBranchSearchOnOpen.current = false;
    input.focus({ preventScroll: true });
  }, []);

  const closeBranchesDrawer = useCallback((reason: 'escape' | 'selection') => {
    restoreBranchTriggerFocus(branchTriggerRef.current, reason);
    setDrawer((current) => current === 'branches' ? 'none' : current);
  }, []);

  async function submitBranch(kind: GitBranchAction, branch: string) {
    const accepted = await props.onBranch(kind, branch);
    if (accepted) closeBranchesDrawer('selection');
    return accepted;
  }

  useEffect(() => {
    if (effectiveDrawer === 'none') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented
          && !(event.target instanceof Element && event.target.closest('[role="menu"], [role="alertdialog"]'))) {
        event.preventDefault();
        if (effectiveDrawer === 'branches') closeBranchesDrawer('escape');
        else setDrawer('none');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [effectiveDrawer, closeBranchesDrawer]);

  const status = compactStatusSummary(worktree, props.hasModel, locale);
  const action = primaryAction(worktree, props.hasModel, locale, props.activeAction);
  const showSplitToggle = Boolean(props.hasModel && worktree && !action.resume && !action.configureModel);
  const primaryDisabled = action.disabled
    || (!!worktree?.detached && !props.activeAction && !action.resume && !action.configureModel)
    || (props.busy && !action.resume && !action.configureModel);

  const primaryIcon = action.configureModel
    ? 'settings'
    : action.resume
      ? worktree?.sessionStatus === 'pushFailed' || worktree?.sessionStatus === 'conflict'
        ? 'alert'
        : 'history'
      : props.activeAction
        ? 'sparkles'
        : 'upload';

  const transientExpanded = effectiveDrawer !== 'none';
  const onDesiredHeightChange = props.onDesiredHeightChange;

  const measureAndReportHeight = useCallback(() => {
    const bar = barRef.current;
    if (!bar || !onDesiredHeightChange) return;
    const measured = Math.ceil(bar.scrollHeight);
    const clamped = Math.min(
      WINDOW_DIMENSIONS.compactMaxHeight,
      Math.max(WINDOW_DIMENSIONS.compactMinHeight, measured),
    );
    const previous = lastReportedHeightRef.current;
    if (previous && previous.height === clamped && previous.transientExpanded === transientExpanded) {
      return;
    }
    lastReportedHeightRef.current = { height: clamped, transientExpanded };
    onDesiredHeightChange(clamped, transientExpanded);
  }, [onDesiredHeightChange, transientExpanded]);

  useLayoutEffect(() => {
    measureAndReportHeight();
  }, [
    measureAndReportHeight,
    effectiveDrawer,
    expandedSections.local,
    expandedSections.remote,
    expandedSections.worktree,
    keptFiles.length,
    localKeepOpen,
    normalFiles.length,
    props.customActions.length,
    props.activeAction?.id,
    props.runCommands?.length,
    props.activeRunCount,
    openedNotice,
    remoteBranches.length,
    repoWorktrees.length,
    repository?.id,
    repository?.branches.length,
    selectedKeptFiles.length,
    state.repositories.length,
    worktree?.worktreeId,
    trackedRemote?.branch,
    remoteStatus?.summary,
    remoteStatus?.reason,
  ]);

  useEffect(() => {
    const bar = barRef.current;
    if (!bar || !onDesiredHeightChange || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      measureAndReportHeight();
    });
    observer.observe(bar);
    return () => observer.disconnect();
  }, [measureAndReportHeight, onDesiredHeightChange]);

  const statusIndicator = status.tone === 'running'
    ? <Spinner className="compact-status-spinner" />
    : <span className="status-dot" />;

  return (
    <div
      className="compact-bar"
      ref={barRef}
      role="region"
      aria-label={t.compact.barLabel}
    >
      <header
        className="compact-top"
        data-tauri-drag-region
        onMouseDown={(event) => handleDragRegionDoubleClick(event, () => {
          if (props.pinBusy) return;
          setDrawer('none');
          props.onExpand();
        })}
      >
        <div className="compact-context" data-tauri-drag-region>
          <Button
            className="compact-repo-button"
            disabled={!!repositoryPicker.pending}
            aria-busy={!!repositoryPicker.pending}
            aria-expanded={effectiveDrawer === 'projects'}
            aria-label={`${repoLabel} · ${t.compact.switchProject}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setDrawer(effectiveDrawer === 'projects' ? 'none' : 'projects')}
            title={repoLabel}
          >
            <span className="compact-repo mono truncate">{repoLabel}</span>
            <RotatingChevron open={effectiveDrawer === 'projects'} direction="down-up" className="compact-chevron" />
          </Button>
          {worktree && !missingGit && (
            <>
              <span className="compact-sep muted" data-tauri-drag-region aria-hidden="true">/</span>
              <Button
                {...branchPickerFocusEvents}
                ref={branchTriggerRef}
                className="compact-branch-button"
                aria-expanded={effectiveDrawer === 'branches'}
                aria-controls={effectiveDrawer === 'branches' ? branchDrawerId : undefined}
                aria-label={t.header.branchesTitle}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  const opening = effectiveDrawer !== 'branches';
                  focusBranchSearchOnOpen.current = opening && event.detail === 0;
                  setDrawer(opening ? 'branches' : 'none');
                }}
                title={worktree.mergeInProgress ? `${branchLabel} · ${t.localGit.mergePaused}` : branchLabel}
              >
                {worktree.mergeInProgress && <span className="status-dot status-conflict" />}
                <span className="compact-branch mono truncate">{branchLabel}</span>
                <RotatingChevron open={effectiveDrawer === 'branches'} direction="down-up" className="compact-chevron" />
              </Button>
            </>
          )}
          <div className="compact-drag-spacer" data-tauri-drag-region />
        </div>
        <div className="row compact-tools">
          {props.onBindRemote ? (
            <RemoteBindingTrigger compact disabled={props.bindRemoteDisabled} awaitingStatus={props.bindRemoteAwaitingStatus}
              onClick={() => { setDrawer('none'); props.onBindRemote?.(); }} />
          ) : remoteStatus && (
            <Button
              className={`compact-remote-button mono ${trackedRemote?.behind ? 'warning' : trackedRemote ? '' : 'muted'}`}
              aria-label={t.header.remoteDetails}
              aria-expanded={effectiveDrawer === 'remote'}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setDrawer(effectiveDrawer === 'remote' ? 'none' : 'remote')}
              title={trackedRemote ? `${trackedRemote.branch} · ${remoteStatus.summary}` : remoteStatus.summary}
            >
              {trackedRemote ? (
                <>
                  <span>↑{trackedRemote.ahead}</span>{' '}
                  <span>↓{trackedRemote.behind}</span>
                </>
              ) : (
                <span className="truncate">{remoteStatus.shortLabel}</span>
              )}
            </Button>
          )}
          <IconButton
            icon="expand"
            label={t.compact.expandWindow}
            disabled={props.pinBusy}
            onMouseDown={(event) => event.preventDefault()}
            onClick={props.onExpand}
          />
          <WindowPinButton pinned={props.pinned} disabled={props.pinBusy} onPin={props.onPin} />
          <IconButton
            icon="settings"
            label={t.header.settings}
            className={props.hasUpdate ? 'has-update' : ''}
            data-has-update={props.hasUpdate ? 'true' : undefined}
            disabled={props.pinBusy}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => props.onSettings(transientExpanded)}
          />
        </div>
      </header>

      {effectiveDrawer === 'projects' && (
        <CompactProjectsDrawer
          state={state}
          actions={props.repositoryMenuActions}
          repositoryPicker={repositoryPicker}
          repositoryReadsAvailable={props.repositoryReadsAvailable}
          onCloseDrawer={() => setDrawer('none')}
          onSwitchWorktree={props.onSwitchWorktree}
          onExpandTarget={props.onExpandTarget}
        />
      )}

      {effectiveDrawer === 'branches' && worktree && (
        <CompactBranchesDrawer
          id={branchDrawerId}
          searchInputRef={focusBranchSearch}
          state={state}
          repository={repository}
          worktree={worktree}
          repoWorktrees={repoWorktrees}
          branchDisabled={branchDisabled}
          expandedSections={expandedSections}
          onSetSection={setSection}
          onClose={() => closeBranchesDrawer('selection')}
          onSwitchWorktree={(id) => { closeBranchesDrawer('selection'); props.onSwitchWorktree(id); }}
          onSubmitBranch={submitBranch}
          management={props.branchManagement}
          directoryActions={props.repositoryMenuActions}
        />
      )}

      {effectiveDrawer === 'remote' && remoteStatus && (
        <CompactRemoteDrawer
          status={remoteStatus}
          repoWorktrees={repoWorktrees}
          pullBusy={props.pullBusy}
          onCloseDrawer={() => setDrawer('none')}
          onPull={props.onPull}
        />
      )}

      {effectiveDrawer === 'files' && worktree && (
        <CompactFilesDrawer
          worktree={worktree}
          normalFiles={normalFiles}
          keptFiles={keptFiles}
          localKeepOpen={localKeepOpen}
          onToggleLocalKeep={() => setLocalKeepOpen((prev) => !prev)}
          onSelect={props.onSelect}
        />
      )}

      {effectiveDrawer === 'actions' && worktree && (
        <CompactActionsDrawer
          customActions={props.customActions}
          activeAction={props.activeAction}
          onCloseDrawer={() => setDrawer('none')}
          onSelectAction={props.onSelectAction}
          onNewAction={props.onNewAction}
          onManageActions={props.onManageActions}
        />
      )}

      {effectiveDrawer === 'run' && worktree && (
        <CompactRunDrawer
          worktreeId={worktree.worktreeId}
          commands={(props.compareRunCommandUsage ? props.runCommands?.toSorted(props.compareRunCommandUsage) : props.runCommands) ?? []}
          processes={props.runProcesses ?? []}
          busyIds={props.runBusyIds ?? []}
          selectedCommandId={selectedRunId}
          onSelectCommand={(id) => setSelectedRunId(id)}
          onStart={(cmd) => {
            setSelectedRunId(cmd.id);
            props.onStartRunCommand?.(cmd);
          }}
          onStop={(process) => props.onStopRunCommand?.(process)}
          onRestart={(cmd, process) => {
            setSelectedRunId(cmd.id);
            props.onRestartRunCommand?.(cmd, process);
          }}
          onOpenLogs={(pid) => {
            setDrawer('none');
            props.onOpenRunLogs?.(pid);
          }}
          onManageInMain={(mode) => {
            setDrawer('none');
            props.onManageRunFromCompact?.(mode);
          }}
        />
      )}

      <footer className="compact-bottom">
        {notice ? (
          <CompactNoticeStatus
            notice={notice}
            detailsId={noticeDetailsId}
            expanded={effectiveDrawer === 'notice'}
            onToggle={() => {
              setOpenedNotice(notice);
              setDrawer(effectiveDrawer === 'notice' ? 'none' : 'notice');
            }}
            onPauseChange={props.onNoticePauseChange}
            onOpenModelSettings={() => props.onOpenModelSettings(transientExpanded)}
          />
        ) : !worktree ? (
          <Button
            className="compact-status compact-status-muted"
            data-expand-target="repo"
            disabled={!!repositoryPicker.pending || repositoryPicker.locked}
            onClick={() => {
              if (props.repositoryReadsAvailable) {
                repositoryPicker.pick('openRepository');
              } else {
                props.onExpandTarget('repo');
              }
            }}
          >
            <Icon name="folder" className="compact-folder-icon" />
            <span className="compact-status-text truncate">{t.changes.openLocalRepository}</span>
          </Button>
        ) : canShowSelectionTrigger ? (
          <div className="compact-selection-group min-width-zero">
            {worktree.files.length > 0 && (
              <Checkbox
                className="file-checkbox"
                checked={allNormalSelected}
                indeterminate={selectAllIndeterminate}
                disabled={normalFiles.length === 0 && selectedList.length === 0}
                aria-label={
                  allNormalSelected || (normalFiles.length === 0 && selectedList.length > 0)
                    ? t.changes.deselectAll
                    : t.changes.selectAll
                }
                onCheckedChange={props.onSelectAll}
              />
            )}
            <Button
              className={`compact-files-trigger ${selectedList.length === 0 ? 'is-muted' : props.hasModel ? 'is-ready' : 'is-warning'}`}
              aria-expanded={effectiveDrawer === 'files'}
              onClick={() => setDrawer(effectiveDrawer === 'files' ? 'none' : 'files')}
            >
              <span className="truncate">
                {worktree.files.length ? t.compact.selectedTrigger(selectedList.length, totalSelectable) : t.changes.submoduleChangesTitle}
              </span>
              {!props.hasModel && selectedList.length > 0 && (
                <span className="warning small compact-inline-note">· {t.compact.noModelBadge}</span>
              )}
              <RotatingChevron open={effectiveDrawer === 'files'} direction="down-up" className="compact-chevron" />
            </Button>
          </div>
        ) : status.expandTarget ? (
          <Button
            className={`compact-status compact-status-${status.tone}`}
            data-expand-target={status.expandTarget}
            onClick={() => props.onExpandTarget(status.expandTarget!)}
            title={status.label}
          >
            {statusIndicator}
            <span className="compact-status-text truncate">{status.label}</span>
          </Button>
        ) : (
          <div
            className={`compact-status compact-status-static compact-status-${status.tone}`}
            role="status"
            title={status.label}
          >
            {statusIndicator}
            <span className="compact-status-text truncate">{status.label}</span>
          </div>
        )}

        <div className="compact-bottom-right">
          {worktree && (() => {
            const cmds = props.runCommands ?? [];
            const procs = props.runProcesses ?? [];
            const busySet = props.runBusyIds ?? [];
            const runningCmd = cmds.find((c) => {
              const pid = makeRunProcessId(worktree.worktreeId, c.id);
              const proc = procs.find((p) => p.processId === pid);
              return isRunProcessActive(proc?.status);
            });
            const quickCmd = cmds.find((c) => c.id === selectedRunId) ?? runningCmd ?? cmds[0];
            const quickPid = quickCmd ? makeRunProcessId(worktree.worktreeId, quickCmd.id) : null;
            const quickProc = quickPid ? procs.find((p) => p.processId === quickPid) : undefined;
            const quickRunning = isRunProcessActive(quickProc?.status);
            const quickStopping = quickProc?.status === 'stopping' || Boolean(quickPid && busySet.includes(`stopping:${quickPid}`));
            const quickRestarting = Boolean(quickPid && busySet.includes(`restarting:${quickPid}`));
            const quickStartBusy = Boolean(quickPid && busySet.includes(quickPid)) || quickStopping || quickRestarting;
            const activeCount = props.activeRunCount ?? 0;

            if (!quickCmd) {
              return (
                <Button
                  className="compact-idea-picker is-empty"
                  aria-label={t.run.buttonLabel}
                  tooltip={t.run.buttonLabel}
                  aria-expanded={effectiveDrawer === 'run'}
                  data-compact-run-trigger
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setDrawer(effectiveDrawer === 'run' ? 'none' : 'run')}
                >
                  <Icon name="play" className="run-start-icon" />
                  <RotatingChevron open={effectiveDrawer === 'run'} direction="down-up" className="compact-chevron" />
                </Button>
              );
            }

            const iconId = resolveRunCommandIcon(quickCmd.icon, quickCmd.command, quickCmd.label);
            return (
              <div className="compact-idea-run">
                <Button
                  className={`compact-idea-picker ${activeCount > 0 ? 'has-running' : ''}`}
                  aria-label={activeCount > 0 ? t.run.runningBadgeTitle(activeCount) : `${quickCmd.label} · ${t.run.buttonLabel}`}
                  title={quickCmd.label}
                  aria-expanded={effectiveDrawer === 'run'}
                  data-compact-run-trigger
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setDrawer(effectiveDrawer === 'run' ? 'none' : 'run')}
                >
                  <RunCommandIcon icon={iconId} size="sm" running={quickRunning} />
                  {activeCount > 1 && (
                    <Badge className="compact-run-multi" aria-hidden="true">{activeCount}</Badge>
                  )}
                  <RotatingChevron open={effectiveDrawer === 'run'} direction="down-up" className="compact-chevron" />
                </Button>
                {quickRunning && quickProc ? (
                  <IconButton
                    icon="square"
                    className="compact-idea-act run-stop-icon"
                    label={`${t.run.stopAction} ${quickCmd.label}`}
                    disabled={quickStopping}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => props.onStopRunCommand?.(quickProc)}
                  />
                ) : (
                  <IconButton
                    icon="play"
                    className="compact-idea-act run-start-icon"
                    label={`${t.run.startAction} ${quickCmd.label}`}
                    disabled={quickStartBusy}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => props.onStartRunCommand?.(quickCmd)}
                  />
                )}
              </div>
            );
          })()}
          <ButtonGroup className={`primary-button-group compact-primary-group ${action.disabled && worktree?.readError ? 'is-worktree-blocked' : ''} ${action.resume ? `resume-button-group resume-${worktree?.sessionStatus ?? 'running'}` : ''}`}>
            <Button
              className="primary action-split-main"
              disabled={primaryDisabled}
              title={action.label}
              onClick={
                action.configureModel
                  ? props.onConfigureModel
                  : action.resume
                    ? () => props.onExpandTarget('dock')
                    : props.onPrimary
              }
            >
              <Icon name={primaryIcon} />
              <span className="truncate">{action.label}</span>
            </Button>
            {showSplitToggle && (
              <Button
                className="primary action-split-toggle"
                aria-label={t.footer.switchActionAriaLabel}
                aria-expanded={effectiveDrawer === 'actions'}
                disabled={props.busy}
                onClick={() => setDrawer(effectiveDrawer === 'actions' ? 'none' : 'actions')}
              >
                <RotatingChevron open={effectiveDrawer === 'actions'} direction="down-up" />
              </Button>
            )}
          </ButtonGroup>
        </div>
      </footer>
      {effectiveDrawer === 'notice' && notice && (
        <CompactNoticeDetails
          id={noticeDetailsId}
          notice={notice}
          onDismiss={() => {
            setDrawer('none');
            props.onDismissNotice();
          }}
        />
      )}
    </div>
  );
}
