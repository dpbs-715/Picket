import { useMemo, useRef, useState } from 'react';
import type { GitBranchAction } from '../../../../shared/git-branch-protocol';
import { useI18n } from '../../../i18n';
import { Icon, IconButton, RotatingChevron, handleDragRegionDoubleClick } from '../../../ui/controls';
import { Badge } from '../../../ui/shadcn/badge';
import { Button } from '../../../ui/shadcn/button';
import { AnimatedCollapsibleContent, Collapsible, CollapsibleTrigger } from '../../../ui/shadcn/collapsible';
import { EmptyDescription } from '../../../ui/shadcn/empty';
import { Popover } from '../../../ui/shadcn/popover';
import { ToggleGroup, ToggleGroupItem } from '../../../ui/shadcn/toggle-group';
import type { RepositoryMenuActions } from '../hooks/useRepositoryMenuActions';
import { sortLocalBranchesByUsage } from '../state/navigationUsage';
import { describeRemoteStatus } from '../state/remoteStatus';
import { isActiveSession, isProtected, orderedMessages } from '../state/workbench';
import type { Repository, WorkbenchState, Worktree } from '../state/workbench';
import type { RepositoryPickerControls } from '../types';
import { BranchMenuItem } from './BranchMenuItem';
import { branchPickerFocusEvents, restoreBranchTriggerFocus } from './branchPickerFocus';
import { RemoteBindingTrigger } from './RemoteBindingTrigger';
import { RemoteBranchTree } from './RemoteBranchTree';
import { RemoteStatusDetails } from './RemoteStatusDetails';
import { RepositoryMenuList } from './RepositoryMenuList';
import { WindowPinButton } from './WindowPinButton';

export type WorkbenchMainView = 'git' | 'run';

type Menu = 'repository' | 'history' | 'branch' | 'remote' | null;
type BranchSection = 'local' | 'remote' | 'worktree';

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
  const branchTriggerRef = useRef<HTMLButtonElement>(null);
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
  const branchUsage = state.navigationUsage.find((entry) => entry.repositoryId === repository?.id)?.branches;
  const localBranches = useMemo(() => sortLocalBranchesByUsage(repository?.branches, branchUsage), [repository?.branches, branchUsage]);
  const remoteBranches = repository?.remoteBranches ?? [];
  const pending = state.worktrees.some(isActiveSession);
  const branchDisabled = props.branchBusy || !!worktree?.readError || repoWorktrees.some(isActiveSession);
  const activeView: WorkbenchMainView = props.activeMainView ?? 'git';
  const activeRunCount = props.activeRunCount ?? 0;

  async function submitBranch(kind: GitBranchAction, branch: string) {
    const accepted = await props.onBranch(kind, branch);
    if (accepted) setMenu(null);
    return accepted;
  }
  function changeMenu(name: NonNullable<Menu>, open: boolean) {
    setMenu((current) => open ? name : current === name ? null : current);
  }
  function setSectionOpen(section: BranchSection, open: boolean) {
    setExpandedSections((previous) => ({ ...previous, [section]: open }));
  }
  function switchTree(id: string, expand = false) { props.onSwitch(id, expand); setMenu(null); }
  const close = () => setMenu(null);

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
              {!state.worktrees.length && <EmptyDescription className="muted menu-note">{t.header.noSessionHistory}</EmptyDescription>}
              {state.worktrees.map((tree) => {
                const message = orderedMessages(tree.messages)[0];
                return <Button className="history-entry" key={tree.worktreeId} onClick={() => switchTree(tree.worktreeId, !!message && isActiveSession(tree))}>
                  <span className="row"><span className={`status-dot status-${tree.sessionStatus}`} /><span className="mono truncate">{tree.label}</span><span className="mono muted small truncate">{tree.branch}</span><span className="small muted">{message ? t.messageLabels[message.kind] : t.header.idle}</span></span>
                  <span className="muted small truncate">{message?.title ?? t.header.noActiveSession}</span>
                </Button>;
              })}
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
          <Popover open={menu === 'branch' && !!worktree} onOpenChange={(open, { reason }) => {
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
            trigger={<Button ref={branchTriggerRef} className="context-button">
              {worktree && <span className={`status-dot status-${worktree.sessionStatus}`} />}
              <Icon name="branch" />
              <span className="mono truncate">{worktree?.detached ? t.common.detachedHead : worktree?.branch ?? t.header.noBranchSelected}</span>
              {worktree && <RotatingChevron open={menu === 'branch'} direction="down-up" />}
            </Button>}>
            {worktree && <>
              <Collapsible className="branch-group-section" open={expandedSections.local} onOpenChange={(open) => setSectionOpen('local', open)}>
                <CollapsibleTrigger className="branch-group-toggle">
                  <span className="row"><RotatingChevron open={expandedSections.local} /><span>{t.header.localBranches}</span></span>
                  <span className="branch-group-count muted small">{localBranches.length}</span>
                </CollapsibleTrigger>
                <AnimatedCollapsibleContent>
                  <div className="branch-group-list" data-branch-group="local">
                    {localBranches.length ? localBranches.map((branch) => (
                      <BranchMenuItem
                        key={branch.name}
                        label={branch.name}
                        badge={isProtected(branch.name) ? t.common.protectedBranch : undefined}
                        disabled={!branch.worktreeId && branchDisabled}
                        aria-pressed={!worktree.detached && branch.name === worktree.branch}
                        onClick={() => {
                          if (branch.worktreeId) switchTree(branch.worktreeId);
                          else void submitBranch('switchBranch', branch.name);
                        }}
                      >
                        {branch.worktreeId && branch.worktreeId !== worktree.worktreeId ? (
                          <span className="branch-item-meta truncate">
                            {t.header.jumpToWorktree(state.worktrees.find((tree) => tree.worktreeId === branch.worktreeId)?.label ?? '')}
                          </span>
                        ) : !worktree.detached && branch.name === worktree.branch && <Icon name="check" />}
                      </BranchMenuItem>
                    )) : <EmptyDescription className="muted menu-note">{t.header.noLocalBranches}</EmptyDescription>}
                  </div>
                </AnimatedCollapsibleContent>
              </Collapsible>
              <Collapsible className="branch-group-section" open={expandedSections.remote} onOpenChange={(open) => setSectionOpen('remote', open)}>
                <CollapsibleTrigger className="branch-group-toggle">
                  <span className="row"><RotatingChevron open={expandedSections.remote} /><span>{t.header.remoteBranches}</span></span>
                  <span className="branch-group-count muted small">{remoteBranches.length}</span>
                </CollapsibleTrigger>
                <AnimatedCollapsibleContent>
                  <RemoteBranchTree
                    repository={repository}
                    branchUsage={branchUsage}
                    worktree={worktree}
                    repoWorktrees={repoWorktrees}
                    branchDisabled={branchDisabled}
                    onSwitchWorktree={switchTree}
                    onSubmitBranch={submitBranch}
                  />
                </AnimatedCollapsibleContent>
              </Collapsible>
              {repoWorktrees.length > 1 && <Collapsible className="branch-group-section" open={expandedSections.worktree} onOpenChange={(open) => setSectionOpen('worktree', open)}>
                <CollapsibleTrigger className="branch-group-toggle">
                  <span className="row"><RotatingChevron open={expandedSections.worktree} /><span>{t.header.worktrees}</span></span>
                  <span className="branch-group-count muted small">{repoWorktrees.length}</span>
                </CollapsibleTrigger>
                <AnimatedCollapsibleContent>
                  <div className="branch-group-list" data-branch-group="worktree">
                    {repoWorktrees.map((tree) => <Button className="branch-item" key={tree.worktreeId} aria-pressed={tree.worktreeId === worktree.worktreeId} onClick={() => switchTree(tree.worktreeId)}>
                      <span className="row min-width-zero branch-item-main"><span className={`status-dot status-${tree.sessionStatus}`} /><span className="mono truncate">{tree.label}</span><span className="mono muted small truncate">{tree.detached ? t.common.detachedHead : tree.branch}</span></span><span className="branch-item-meta">{tree.readError ? t.header.worktreeUnavailable : tree.files.length ? t.header.worktreeChangesCount(tree.files.length) : t.header.worktreeClean}</span>
                    </Button>)}
                  </div>
                </AnimatedCollapsibleContent>
              </Collapsible>}
            </>}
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
              {trackedRemote ? <><span>↑ {trackedRemote.ahead}</span><span>↓ {trackedRemote.behind}</span></> : remoteStatus?.shortLabel ?? '—'}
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
