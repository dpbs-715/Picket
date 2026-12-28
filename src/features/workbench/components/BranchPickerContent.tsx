import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefCallback } from 'react';
import type { Branch } from '../../../../shared/generated';
import type { GitBranchAction } from '../../../../shared/git-branch-protocol';
import type { GitRemoteBranch } from '../../../../shared/git-read-protocol';
import { useI18n } from '../../../i18n';
import { Icon } from '../../../ui/controls';
import { Button } from '../../../ui/shadcn/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../../../ui/shadcn/dropdown-menu';
import { EmptyDescription } from '../../../ui/shadcn/empty';
import type { RepositoryMenuActions } from '../hooks/useRepositoryMenuActions';
import { branchCreationIntent, type BranchManagementIntent } from '../state/branchManagement';
import { sortLocalBranchesByUsage } from '../state/navigationUsage';
import { isProtected, type Repository, type WorkbenchState, type Worktree } from '../state/workbench';
import { BranchMenuItem } from './BranchMenuItem';
import { BranchPickerGroup, type BranchSection } from './BranchPickerGroup';
import { BranchPickerToolbar } from './BranchPickerToolbar';
import { branchPickerSearch } from './branchPickerSearch';
import { BranchPickerWorktree } from './BranchPickerWorktree';
import { RemoteBranchTree } from './RemoteBranchTree';
import './branch-management.css';

// Leave room for both the picker and its action menu instead of letting the
// floating menu change sides or cover the selected row in a narrow window.
const sideMenuQuery = '(min-width: 660px)';
const sideMenuFits = () => window.matchMedia(sideMenuQuery).matches;
const noSideMenu = () => false;
function subscribeToSideMenuSpace(listener: () => void) {
  const query = window.matchMedia(sideMenuQuery);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}

interface BranchPickerContentProps {
  compact?: boolean;
  searchInputRef?: RefCallback<HTMLInputElement>;
  state: WorkbenchState;
  repository?: Repository;
  worktree: Worktree;
  repoWorktrees: Worktree[];
  branchDisabled: boolean;
  expandedSections: Record<BranchSection, boolean>;
  onSetSection(section: BranchSection, open: boolean): void;
  onClose(): void;
  onSwitchWorktree(worktreeId: string): void;
  onSubmitBranch(kind: GitBranchAction, branch: string): Promise<boolean>;
  onFetchRemote?(remote: string): void;
  onBranchMenuOpen?(): void;
  branchListLocalOnly?: boolean;
  management?(intent: BranchManagementIntent): boolean;
  directoryActions?: RepositoryMenuActions;
  onLayerActiveChange?(active: boolean): void;
}

interface BranchActionItem {
  id: string;
  label: string;
  group: number;
  disabled?: boolean;
  run(): void;
}

type BranchChoice = { kind: 'local'; branch: Branch } | { kind: 'remote'; branch: GitRemoteBranch };
type BranchDetail = { kind: BranchChoice['kind']; name: string; keyboard: boolean };

export function BranchPickerContent({ compact, searchInputRef, state, repository, worktree, repoWorktrees, branchDisabled,
  expandedSections, onSetSection, onClose, onSwitchWorktree, onSubmitBranch, onFetchRemote, onBranchMenuOpen, branchListLocalOnly,
  management, directoryActions, onLayerActiveChange }: BranchPickerContentProps) {
  const { t } = useI18n();
  const c = t.localGit;
  const sideMenu = useSyncExternalStore(subscribeToSideMenuSpace, sideMenuFits, noSideMenu);
  const inlineActions = compact || !sideMenu;
  // If the menu opens during an activation read/fetch, use its new token once
  // it settles. Closing the menu drops the pending check, not the user's draft.
  const checked = useRef(false);
  const refreshing = !!state.repositoryReads[worktree.repositoryId] || !!state.repositoryBranches[worktree.repositoryId]?.fetching;
  useEffect(() => {
    if (checked.current || refreshing) return;
    checked.current = true;
    onBranchMenuOpen?.();
  }, [refreshing, onBranchMenuOpen]);
  const resultsId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const beforeSearch = useRef<{ height: number; scrollTop: number } | undefined>(undefined);
  const [query, setQuery] = useState('');
  const searching = query.trim().length > 0;
  const layerRef = useRef<HTMLDivElement>(null);
  const activatedRow = useRef<HTMLElement | null>(null);
  const restoreRowFocus = useRef(false);
  const [detail, setDetail] = useState<BranchDetail>();
  const usage = state.navigationUsage.find((entry) => entry.repositoryId === repository?.id)?.branches;
  const local = sortLocalBranchesByUsage(repository?.branches, usage);
  const localByName = new Map(local.map((branch) => [branch.name, branch]));
  const localByUpstream = new Map<string, Branch>();
  for (const branch of local) {
    if (branch.upstream && !localByUpstream.has(branch.upstream)) localByUpstream.set(branch.upstream, branch);
  }
  const worktreeById = new Map(repoWorktrees.map((tree) => [tree.worktreeId, tree]));
  const remotes = repository?.remotes ?? [];
  const matches = branchPickerSearch(query);
  const visibleLocal = searching ? local.filter((branch) => matches(branch.name)) : local;
  const remote = repository?.remoteBranches ?? [];
  const visibleRemote = searching ? remote.filter((branch) => matches(branch.name)) : remote;
  const visibleRemotes = searching ? remotes.filter((name) => matches(name)) : remotes;
  const visibleWorktrees = searching ? repoWorktrees.filter((tree) => matches(tree.label, tree.branch, tree.path)) : repoWorktrees;
  const noMatches = searching && !visibleLocal.length && !visibleRemote.length && !visibleRemotes.length && !visibleWorktrees.length;
  const currentBranch = worktree.detached ? undefined : worktree.branch;
  const checkoutDisabled = branchDisabled || !!worktree.mergeInProgress;
  const writeDisabled = checkoutDisabled || !worktree.branchToken;
  const base = worktree.detached ? worktree.head?.slice(0, 7) ?? t.common.detachedHead : worktree.branch;
  const selectedLocal = detail?.kind === 'local' ? localByName.get(detail.name) : undefined;
  const selectedRemote = detail?.kind === 'remote' ? repository?.remoteBranches?.find((branch) => branch.name === detail.name) : undefined;
  const selected: BranchChoice | undefined = selectedLocal ? { kind: 'local', branch: selectedLocal }
    : selectedRemote ? { kind: 'remote', branch: selectedRemote } : undefined;
  const layerActive = !!selected;

  function askInDock(intent: BranchManagementIntent) {
    if (management?.(intent)) onClose();
  }

  function search(next: string) {
    const list = listRef.current;
    if (list && next.trim()) {
      beforeSearch.current ??= { height: list.offsetHeight, scrollTop: list.scrollTop };
      list.scrollTop = 0;
    }
    setQuery(next);
  }

  useLayoutEffect(() => {
    if (searching || !beforeSearch.current || !listRef.current) return;
    listRef.current.scrollTop = beforeSearch.current.scrollTop;
    beforeSearch.current = undefined;
  }, [searching]);

  function closeDetail() {
    restoreRowFocus.current = true;
    setDetail(undefined);
    onLayerActiveChange?.(false);
  }

  useLayoutEffect(() => {
    if (!layerActive && restoreRowFocus.current) {
      restoreRowFocus.current = false;
      // Move focus as soon as the list is interactive again, before the popup
      // can restore focus to its own container for the removed action panel.
      const row = activatedRow.current;
      if (row?.isConnected && !row.closest('[inert], [hidden]')) row.focus({ preventScroll: true });
      else listRef.current?.querySelector<HTMLButtonElement>('.branch-group-toggle')?.focus({ preventScroll: true });
      return;
    }
    if (!detail || !layerRef.current) return;
    const layer = layerRef.current;
    (detail.keyboard ? layer.querySelector<HTMLButtonElement>('.branch-back-button') ?? layer : layer).focus({ preventScroll: true });
  }, [detail, layerActive]);

  function create(kind: 'newBranch' | 'newWorktree', from?: string | GitRemoteBranch) {
    askInDock(branchCreationIntent(kind, worktree, local, base, from));
  }

  function localBranch(choice: BranchChoice) {
    if (choice.kind === 'local') return choice.branch;
    const matches = (branch?: Branch) => branch?.upstream === choice.branch.name;
    const sameName = localByName.get(choice.branch.localName);
    if (matches(sameName)) return sameName;
    const current = currentBranch ? localByName.get(currentBranch) : undefined;
    if (matches(current)) return current;
    return localByUpstream.get(choice.branch.name);
  }

  function actionsFor(choice: BranchChoice): BranchActionItem[] {
    const branch = localBranch(choice);
    const active = !!branch && branch.name === currentBranch;
    const linked = branch?.worktreeId ? worktreeById.get(branch.worktreeId) : undefined;
    const items: BranchActionItem[] = [];
    if (!active && branch?.worktreeId) {
      items.push({ id: 'open-worktree', group: 0, label: linked ? c.openWorktree(linked.label) : t.header.worktreeUnavailable,
        disabled: !linked || !!linked.readError, run: () => { if (linked) onSwitchWorktree(linked.worktreeId); } });
    } else if (!active) {
      const collision = choice.kind === 'remote' && !branch && localByName.has(choice.branch.localName);
      items.push({ id: 'checkout', group: 0, label: collision ? `${c.checkout}…` : c.checkout,
        disabled: checkoutDisabled || (collision && (!management || !choice.branch.head)), run: () => {
          if (collision && choice.kind === 'remote') create('newBranch', choice.branch);
          else void onSubmitBranch(branch ? 'switchBranch' : 'checkoutRemoteBranch', branch?.name ?? choice.branch.name);
        } });
    } else if (choice.kind === 'remote' || !management || !choice.branch.head) {
      items.push({ id: 'current', group: 0, label: t.gitHistory.currentBranch, disabled: true, run() {} });
    }
    if (!management || !choice.branch.head) return items;
    const source = { name: choice.branch.name, head: choice.branch.head };
    const from = choice.kind === 'remote' ? choice.branch : choice.branch.name;
    items.push({ id: 'create-branch', group: 1, label: choice.kind === 'remote' ? c.newLocalBranch : c.newBranch, disabled: writeDisabled,
      run: () => create('newBranch', from) });
    items.push({ id: 'create-worktree', group: 1, label: c.newWorktree, disabled: writeDisabled, run: () => create('newWorktree', from) });
    if ((!active || choice.kind === 'remote') && !worktree.detached) {
      items.push({ id: 'merge', group: 2, label: c.mergeInto(worktree.branch), disabled: writeDisabled,
        run: () => askInDock({ kind: choice.kind === 'remote' ? 'mergeRemoteBranch' : 'mergeBranch', source }) });
    }
    if (choice.kind === 'local' && !active && !worktree.detached) {
      items.push({ id: 'delete-branch', group: 3, label: c.deleteBranch, disabled: writeDisabled || !!branch?.worktreeId,
        run: () => askInDock({ kind: 'deleteBranch', tip: source }) });
    }
    return items;
  }

  function branchRow(choice: BranchChoice, label = choice.branch.name, depth = 0) {
    const branch = localBranch(choice);
    const current = !!branch && branch.name === currentBranch;
    const selected = detail?.kind === choice.kind && detail.name === choice.branch.name;
    const linked = branch?.worktreeId ? worktreeById.get(branch.worktreeId) : undefined;
    const actions = actionsFor(choice);
    const trigger = <BranchMenuItem label={label} depth={depth} title={choice.branch.name} aria-current={current || undefined} aria-pressed={current}
      aria-label={choice.kind === 'remote' ? choice.branch.name : undefined}
      className={choice.kind === 'remote' ? 'remote-branch-leaf' : 'local-branch-leaf'}
      aria-expanded={inlineActions ? selected : undefined}
      badge={choice.kind === 'local' && isProtected(choice.branch.name) ? t.common.protectedBranch : undefined}
      onClick={(event) => {
        if (event.detail > 1) return;
        activatedRow.current = event.currentTarget;
        if (inlineActions) {
          onLayerActiveChange?.(true);
          setDetail({ kind: choice.kind, name: choice.branch.name, keyboard: event.detail === 0 });
        }
      }}>
      <span className="branch-row-trailing">
        {current ? <Icon name="check" className="branch-current-icon" /> : linked && <span className="branch-item-meta truncate" title={linked.path}>{linked.label}</span>}
        <Icon name="right" className="branch-operation-chevron" />
      </span>
    </BranchMenuItem>;
    if (inlineActions) return trigger;
    return <DropdownMenu modal={false}>
      <DropdownMenuTrigger render={trigger} />
      <DropdownMenuContent className="popover branch-action-menu" side="right" align="start" data-branch-picker-child data-branch-actions
        sideOffset={({ anchor }) => Math.max(8, (listRef.current?.offsetWidth ?? anchor.width) - anchor.width)}
        collisionAvoidance={{ align: 'shift', fallbackAxisSide: 'none' }} aria-label={c.branchActions(choice.branch.name)}>
        {actions.map((action, index) => <Fragment key={action.id}>
          {index > 0 && action.group !== actions[index - 1].group && <DropdownMenuSeparator />}
          <DropdownMenuItem data-branch-action={action.id} disabled={action.disabled} onClick={(event) => { if (event.detail <= 1) action.run(); }} title={action.label}><span className="truncate">{action.label}</span></DropdownMenuItem>
        </Fragment>)}
      </DropdownMenuContent>
    </DropdownMenu>;
  }

  return <div className="branch-picker-viewport">
    <div className="branch-picker-browser" inert={layerActive}>
      <BranchPickerToolbar resultsId={resultsId} query={query} onSearch={search} inputRef={searchInputRef}
        actions={management && {
          remotes, fetching: !!state.repositoryBranches[worktree.repositoryId]?.fetching,
          onFetch: writeDisabled || !worktree.gitMetadataId ? undefined : onFetchRemote,
          createDisabled: writeDisabled || !worktree.head,
          createBranch: () => create('newBranch'), createWorktree: () => create('newWorktree'),
        }} />
      <div id={resultsId} className="branch-picker-list scroll-area" ref={listRef}
        style={searching ? { blockSize: beforeSearch.current?.height } : undefined}>
        {noMatches && <EmptyDescription className="muted menu-note" role="status">{c.noBranchMatches}</EmptyDescription>}
        {!searching && worktree.mergeInProgress && <Button className="branch-item branch-merge-entry" disabled={!management} onClick={() => askInDock({ kind: 'mergeStatus' })}>
          <span className="row"><span className="status-dot status-conflict" />{c.viewMerge}</span><Icon name="right" />
        </Button>}
        {(!searching || visibleLocal.length > 0) && <BranchPickerGroup section="local" label={t.header.localBranches} count={visibleLocal.length}
          open={expandedSections.local} searching={searching} onSetOpen={(open) => onSetSection('local', open)}>
          {visibleLocal.length ? visibleLocal.map((branch) => <Fragment key={branch.name}>{branchRow({ kind: 'local', branch })}</Fragment>)
            : <EmptyDescription className="muted menu-note">{t.header.noLocalBranches}</EmptyDescription>}
        </BranchPickerGroup>}
        {(!searching || visibleRemote.length > 0 || visibleRemotes.length > 0) && <BranchPickerGroup section="remote"
          label={branchListLocalOnly ? t.header.basedOnLocalRecords(t.header.remoteBranches) : t.header.remoteBranches}
          count={visibleRemote.length} open={expandedSections.remote} searching={searching} onSetOpen={(open) => onSetSection('remote', open)}>
          <RemoteBranchTree branches={visibleRemote} remotes={visibleRemotes} branchUsage={usage} currentBranch={currentBranch} searching={searching}
            renderBranch={(branch, label, depth) => branchRow({ kind: 'remote', branch }, label, depth)} />
        </BranchPickerGroup>}
        {(searching ? visibleWorktrees.length > 0 : management || repoWorktrees.length > 1) && <BranchPickerGroup section="worktree"
          label={t.header.worktrees} count={visibleWorktrees.length} open={expandedSections.worktree} searching={searching} onSetOpen={(open) => onSetSection('worktree', open)}>
          {visibleWorktrees.map((tree) => {
            const { worktreeId, gitMetadataId, branchToken, branch, path } = tree;
            return <BranchPickerWorktree key={worktreeId} tree={tree} current={worktreeId === worktree.worktreeId}
              directoryActions={directoryActions} onClose={onClose} onSwitch={() => onSwitchWorktree(worktreeId)}
              onRemove={management ? () => askInDock({ kind: 'removeWorktree', tree: { worktreeId, gitMetadataId, branchToken, branch, path } }) : undefined} />;
          })}
        </BranchPickerGroup>}
      </div>
    </div>
    {layerActive && <div className="branch-picker-layer scroll-area" tabIndex={-1} data-branch-picker-layer ref={layerRef}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeDetail(); } }}>
      {selected && <section className="branch-detail branch-inline-actions" data-branch-actions aria-label={c.branchActions(selected.branch.name)}>
        <div className="branch-detail-heading"><Button className="branch-back-button" aria-label={t.common.back} onClick={closeDetail}><Icon name="left" /></Button><strong className="mono truncate" title={selected.branch.name}>{selected.branch.name}</strong></div>
        {actionsFor(selected).map((action, index, actions) => <Fragment key={action.id}>
          {index > 0 && action.group !== actions[index - 1].group && <div className="branch-action-separator" role="separator" />}
          <Button className="branch-inline-action" data-branch-action={action.id} disabled={action.disabled}
            onClick={(event) => { if (event.detail <= 1) action.run(); }} title={action.label}>
            <span className="truncate">{action.label}</span>
          </Button>
        </Fragment>)}
      </section>}
    </div>}
  </div>;
}
