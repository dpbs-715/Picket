import { useRef, useState } from 'react';
import type { GitBranchAction } from '../../../../shared/git-branch-protocol';
import { useI18n } from '../../../i18n';
import { Icon, IconButton, RotatingChevron, handleDragRegionDoubleClick } from '../../../ui/controls';
import { Badge } from '../../../ui/shadcn/badge';
import { Button } from '../../../ui/shadcn/button';
import { EmptyDescription } from '../../../ui/shadcn/empty';
import { Popover } from '../../../ui/shadcn/popover';
import { ToggleGroup, ToggleGroupItem } from '../../../ui/shadcn/toggle-group';
import type { RepositoryMenuActions } from '../hooks/useRepositoryMenuActions';
import { describeRemoteStatus } from '../state/remoteStatus';
import { isActiveSession, orderedMessages } from '../state/workbench';
import type { Repository, WorkbenchState, Worktree } from '../state/workbench';
import type { RepositoryPickerControls } from '../types';
import type { BranchManagementIntent } from '../state/branchManagement';
import { branchPickerFocusEvents, restoreBranchTriggerFocus } from './branchPickerFocus';
import { BranchPickerContent } from './BranchPickerContent';
import type { BranchSection } from './BranchPickerGroup';
import { RemoteBindingTrigger } from './RemoteBindingTrigger';
import { RemoteStatusDetails } from './RemoteStatusDetails';
import { RepositoryMenuList } from './RepositoryMenuList';
import { WindowPinButton } from './WindowPinButton';

export type WorkbenchMainView = 'git' | 'run';

type Menu = 'repository' | 'history' | 'branch' | 'remote' | null;

interface Props {
  state: WorkbenchState;
  worktree?: Worktree;
  repository?: Repository;
  repositoryMenuActions?: RepositoryMenuActions;
  activeMainView?: WorkbenchMainView;
  activeRunCount?: number;
  pinned: boolean;
  hasUpdate?: boolean;
  repositoryPicker: RepositoryPickerControls;
  branchBusy: boolean;
  branchManagement?(intent: BranchManagementIntent): boolean;
  pullBusy?: boolean;
  bindRemoteDisabled?: boolean;
  bindRemoteOpen?: boolean;
  bindRemoteAwaitingStatus?: boolean;
  pinBusy: boolean;
  onCollapse(): void;
  onPin(): void;
  onSettings(): void;
  onSwitch(worktreeId: string, expand?: boolean): void;
  onBranch(kind: GitBranchAction, branch: string): Promise<boolean>;
  onPull(): void;
  onBindRemote?(): void;
  onSelectMainView?(view: WorkbenchMainView): void;
}

export function ContextHeader(props: Props) {
  const { locale, t } = useI18n();
  const [menu, setMenu] = useState<Menu>(null);
  const [branchPickerVisit, setBranchPickerVisit] = useState(0);
  const branchTriggerRef = useRef<HTMLButtonElement>(null);
  const branchLayerActive = useRef(false);
  const [returnBranchFocus, setReturnBranchFocus] = useState(true);
  const [expandedSections, setExpandedSections] = useState<Record<BranchSection, boolean>>({
    local: true,
    remote: false,
    worktree: false,
  });
  const { state, worktree, repository, repositoryPicker } = props;
  const repoLabel = repositoryPicker.pending === 'createLocalRepository'
    ? t.header.creatingRepository
    : repository?.name ?? (repositoryPicker.pending ? t.header.opening : t.header.openRepository);
  const missingGit = worktree?.readError?.kind === 'notInitialized';
  const remoteStatus = worktree ? describeRemoteStatus(worktree, locale) : undefined;
  const trackedRemote = remoteStatus?.tracked;
  const repoWorktrees = state.worktrees.filter((tree) => tree.repositoryId === repository?.id);
  const pending = state.worktrees.some((tree) => tree.mergeInProgress || isActiveSession(tree));
  const branchDisabled = props.branchBusy || !!worktree?.readError || repoWorktrees.some(isActiveSession);
  const activeView: WorkbenchMainView = props.activeMainView ?? 'git';
  const activeRunCount = props.activeRunCount ?? 0;

  async function submitBranch(kind: GitBranchAction, branch: string) {
    const accepted = await props.onBranch(kind, branch);
    if (accepted) setMenu(null);
    return accepted;
  }
  function changeMenu(name: NonNullable<Menu>, open: boolean) {
    if (name === 'branch' || open) branchLayerActive.current = false;
    // The popup stays mounted during its exit. A quick reopen still starts at the list.
    if (name === 'branch' && open && menu !== 'branch') setBranchPickerVisit((visit) => visit + 1);
    setMenu((current) => open ? name : current === name ? null : current);
  }
  function setSectionOpen(section: BranchSection, open: boolean) {
    setExpandedSections((previous) => ({ ...previous, [section]: open }));
  }
  function switchTree(id: string, expand = false) { props.onSwitch(id, expand); setMenu(null); }
  const close = () => { branchLayerActive.current = false; setMenu(null); };

  return <header className="context-header">
    <div
      className="context-row context-top"
      data-tauri-drag-region
      onMouseDown={(event) => handleDragRegionDoubleClick(event, () => {
        if (props.pinBusy) return;
        close();
        props.onCollapse();
      })}
    >
      <div className="menu-anchor repository-anchor" data-tauri-drag-region>
        <Popover open={menu === 'repository'} onOpenChange={(open) => changeMenu('repository', open)}
          title={t.header.repositoriesTitle} className="repository-menu" disabled={!!repositoryPicker.pending}
          trigger={<Button className="context-button repository-button" aria-busy={!!repositoryPicker.pending}>
            <span className="mono truncate">{repoLabel}</span>
            <RotatingChevron open={menu === 'repository'} direction="down-up" />
          </Button>}>
          <RepositoryMenuList
            state={state}
            actions={props.repositoryMenuActions}
            repositoryPicker={repositoryPicker}
            onSwitch={switchTree}
            onClose={close}
          />
        </Popover>
      </div>
      <div className="row header-tools">
        <div className="menu-anchor">
          <Popover open={menu === 'history'} onOpenChange={(open) => changeMenu('history', open)}
            title={t.header.sessionHistory} className="history-menu" align="end"
            trigger={<IconButton icon="history" label={t.header.sessionHistory} className={pending ? 'has-pending' : ''} />}>
              <div className="menu-title">{t.header.sessionHistory} <span className="muted small">{t.header.byWorktree}</span></div>
              <div className="history-list scroll-area">
                {!state.worktrees.length && <EmptyDescription className="muted menu-note">{t.header.noSessionHistory}</EmptyDescription>}
                {state.worktrees.map((tree) => {
                  const message = orderedMessages(tree.messages)[0];
                  const current = tree.worktreeId === worktree?.worktreeId;
                  const status = tree.mergeInProgress ? t.localGit.mergePaused : message ? t.messageLabels[message.kind] : t.header.idle;
                  const summary = message?.title ?? (tree.mergeInProgress ? tree.path : t.header.noActiveSession);
                  return <Button className="history-entry" key={tree.worktreeId} aria-current={current || undefined}
                    onClick={() => switchTree(tree.worktreeId, !!message && isActiveSession(tree))}>
                    <span className="row">
                      {current && <Icon name="check" className="picker-check" />}
                      <span className={`status-dot status-${tree.mergeInProgress ? 'conflict' : tree.sessionStatus}`} />
                      <span className="mono truncate" title={tree.label}>{tree.label}</span>
                      <span className="mono muted small truncate" title={tree.branch}>{tree.branch}</span>
                      <span className="small muted">{status}</span>
                    </span>
                    <span className="muted small truncate" title={summary}>{summary}</span>
                  </Button>;
                })}
              </div>
          </Popover>
        </div>
        <IconButton
          icon="collapse"
          label={t.header.collapseWindow}
          disabled={props.pinBusy}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => { close(); props.onCollapse(); }}
        />
        <WindowPinButton pinned={props.pinned} disabled={props.pinBusy} onPin={props.onPin} />
        <IconButton icon="settings" label={t.header.settings} className={props.hasUpdate ? 'has-update' : ''} data-has-update={props.hasUpdate ? 'true' : undefined} onClick={() => { close(); props.onSettings(); }} />
      </div>
    </div>
    <div className="context-row context-bottom">
      <div className="row context-path">
        {!missingGit && <div className="menu-anchor branch-anchor" {...branchPickerFocusEvents}
          onPointerDownCapture={(event) => {
            branchPickerFocusEvents.onPointerDownCapture(event);
            setReturnBranchFocus(false);
          }}
          onClickCapture={(event) => setReturnBranchFocus(event.detail === 0)}>
          <Popover open={menu === 'branch' && !!worktree} onOpenChange={(open, details) => {
            const { reason, event } = details;
            const withinAction = (target: EventTarget | null) => target instanceof Element && !!target.closest('[data-branch-picker-child]');
            // Action popups live outside the scrollable picker so they can open beside it.
            // Inside an action level, Escape returns to the list before closing the picker.
            const withinLayer = event.target instanceof Element && !!event.target.closest('[data-branch-picker-layer]');
            const clearingSearch = event.target instanceof HTMLInputElement && !!event.target.value && !!event.target.closest('.branch-picker-search');
            if (!open && ((reason === 'outside-press' || reason === 'escape-key') && withinAction(event.target)
              || reason === 'escape-key' && (withinLayer || clearingSearch)
              || reason === 'focus-out' && (branchLayerActive.current || event instanceof FocusEvent && withinAction(event.relatedTarget)))) {
              details.cancel();
              return;
            }
            if (!open && reason === 'escape-key') {
              // Return focus before the closing animation can unmount the focused row.
              restoreBranchTriggerFocus(branchTriggerRef.current, 'escape');
            } else if (!open && reason === 'outside-press') {
              setReturnBranchFocus(false);
            }
            changeMenu('branch', open);
          }}
            title={t.header.branchesTitle} className="branch-menu" disabled={!worktree}
            initialFocus={(interaction) => interaction === 'keyboard'}
            finalFocus={returnBranchFocus}
            trigger={<Button ref={branchTriggerRef} className="context-button" title={worktree?.mergeInProgress ? t.localGit.mergePaused : undefined}>
              {worktree && <span className={`status-dot status-${worktree.mergeInProgress ? 'conflict' : worktree.sessionStatus}`} />}
              <Icon name="branch" />
              <span className="mono truncate">{worktree?.detached ? t.common.detachedHead : worktree?.branch ?? t.header.noBranchSelected}</span>
              {worktree && <RotatingChevron open={menu === 'branch'} direction="down-up" />}
            </Button>}>
            {worktree && <BranchPickerContent key={branchPickerVisit} state={state} worktree={worktree} repository={repository} repoWorktrees={repoWorktrees}
              expandedSections={expandedSections} onSetSection={setSectionOpen} branchDisabled={branchDisabled}
              onClose={close} onSwitchWorktree={switchTree} onSubmitBranch={submitBranch}
              management={props.branchManagement && ((intent) => {
                const opened = props.branchManagement!(intent);
                if (opened) setReturnBranchFocus(false);
                return opened;
              })} directoryActions={props.repositoryMenuActions}
              onLayerActiveChange={(active) => { branchLayerActive.current = active; }} />}
          </Popover>
        </div>}
        {!missingGit && <div className="menu-anchor remote-anchor">
          {props.onBindRemote ? (
            <RemoteBindingTrigger expanded={props.bindRemoteOpen} disabled={props.bindRemoteDisabled}
              awaitingStatus={props.bindRemoteAwaitingStatus}
              onClick={() => { close(); props.onBindRemote?.(); }} />
          ) : <Popover open={menu === 'remote' && !!remoteStatus} onOpenChange={(open) => changeMenu('remote', open)}
            title={t.header.remoteDetails} className="remote-menu" disabled={!remoteStatus}
            trigger={<Button
              className={`context-button remote-button mono ${trackedRemote?.behind ? 'warning' : ''}`}
              aria-label={t.header.remoteDetails}
              title={remoteStatus?.summary}
            >
              {trackedRemote ? <><span>↑ {trackedRemote.ahead}</span><span>↓ {trackedRemote.behind}</span></> : <span className="truncate">{remoteStatus?.shortLabel ?? '—'}</span>}
            </Button>}>
            {remoteStatus && <>
              <RemoteStatusDetails status={remoteStatus} />
              {!worktree?.readError && <div className="menu-divider"><Button className="secondary" disabled={props.pullBusy || repoWorktrees.some(isActiveSession)} onClick={() => { close(); props.onPull(); }}>{props.pullBusy ? t.header.syncing : t.header.pullAndRebase}</Button></div>}
            </>}
          </Popover>}
        </div>}
      </div>
      {worktree && (
        <ToggleGroup className="main-view-switch" aria-label={t.run.viewSwitchLabel} value={activeView}
          onValueChange={(view) => { close(); props.onSelectMainView?.(view); }}>
          <ToggleGroupItem
            value="git"
            className={`main-view-tab ${activeView === 'git' ? 'is-active' : ''}`}
            data-main-view="git"
          >
            {t.run.gitTabLabel}
          </ToggleGroupItem>
          <ToggleGroupItem
            value="run"
            className={`main-view-tab ${activeView === 'run' ? 'is-active' : ''} ${activeRunCount > 0 ? 'has-running' : ''}`}
            data-main-view="run"
            data-run-trigger
            title={activeRunCount > 0 ? t.run.runningBadgeTitle(activeRunCount) : t.run.runTabLabel}
          >
            <span>{t.run.runTabLabel}</span>
            {activeRunCount > 0 && (
              <Badge className="main-view-run-pill" aria-hidden="true">
                <span className="main-view-run-dot" />
                <span>{activeRunCount}</span>
              </Badge>
            )}
          </ToggleGroupItem>
        </ToggleGroup>
      )}
    </div>
  </header>;
}
