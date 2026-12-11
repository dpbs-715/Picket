import { useMemo, type RefCallback } from 'react';
import type { GitBranchAction } from '../../../../shared/git-branch-protocol';
import { useI18n } from '../../../i18n';
import { Icon, RotatingChevron } from '../../../ui/controls';
import { MOTION_DURATION, MOTION_EASE, m, useInstantMotion } from '../../../ui/motion';
import { Button } from '../../../ui/shadcn/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../../ui/shadcn/collapsible';
import { EmptyDescription } from '../../../ui/shadcn/empty';
import { sortLocalBranchesByUsage } from '../state/navigationUsage';
import { isProtected, type Repository, type WorkbenchState, type Worktree } from '../state/workbench';
import { BranchMenuItem } from './BranchMenuItem';
import { branchPickerFocusEvents } from './branchPickerFocus';
import { RemoteBranchTree } from './RemoteBranchTree';

export type BranchSection = 'local' | 'remote' | 'worktree';

interface CompactBranchesDrawerProps {
  id: string;
  firstGroupRef: RefCallback<HTMLButtonElement>;
  state: WorkbenchState;
  repository?: Repository;
  worktree: Worktree;
  repoWorktrees: Worktree[];
  branchDisabled: boolean;
  expandedSections: Record<BranchSection, boolean>;
  onToggleSection(section: BranchSection): void;
  onCloseDrawer(): void;
  onSwitchWorktree(worktreeId: string): void;
  onSubmitBranch(kind: GitBranchAction, branch: string): Promise<boolean>;
}

export function CompactBranchesDrawer({
  id,
  firstGroupRef,
  state,
  repository,
  worktree,
  repoWorktrees,
  branchDisabled,
  expandedSections,
  onToggleSection,
  onCloseDrawer,
  onSwitchWorktree,
  onSubmitBranch,
}: CompactBranchesDrawerProps) {
  const { t } = useI18n();
  const instantMotion = useInstantMotion();
  const branchUsage = state.navigationUsage.find((entry) => entry.repositoryId === repository?.id)?.branches;
  const localBranches = useMemo(() => sortLocalBranchesByUsage(repository?.branches, branchUsage), [repository?.branches, branchUsage]);
  const remoteBranches = repository?.remoteBranches ?? [];

  return (
    <m.div
      key="drawer-branches"
      {...branchPickerFocusEvents}
      id={id}
      className="compact-drawer compact-branches-drawer scroll-area"
      role="region"
      aria-label={t.header.branchesTitle}
      initial={instantMotion ? false : { opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE }}
    >
      <Collapsible className="branch-group-section" open={expandedSections.local} onOpenChange={() => onToggleSection('local')}>
        <CollapsibleTrigger ref={firstGroupRef} className="branch-group-toggle">
          <span className="row"><RotatingChevron open={expandedSections.local} /><span>{t.header.localBranches}</span></span>
          <span className="branch-group-count muted small">{localBranches.length}</span>
        </CollapsibleTrigger>
        <CollapsibleContent className="branch-group-list" data-branch-group="local">
            {localBranches.length ? localBranches.map((branch) => (
              <BranchMenuItem
                key={branch.name}
                label={branch.name}
                badge={isProtected(branch.name) ? t.common.protectedBranch : undefined}
                disabled={!branch.worktreeId && branchDisabled}
                aria-pressed={!worktree.detached && branch.name === worktree.branch}
                onClick={() => {
                  if (branch.worktreeId) {
                    onCloseDrawer();
                    onSwitchWorktree(branch.worktreeId);
                  } else {
                    void onSubmitBranch('switchBranch', branch.name);
                  }
                }}
              >
                {branch.worktreeId && branch.worktreeId !== worktree.worktreeId ? (
                  <span className="branch-item-meta truncate">
                    {t.header.jumpToWorktree(state.worktrees.find((tree) => tree.worktreeId === branch.worktreeId)?.label ?? '')}
                  </span>
                ) : (
                  !worktree.detached && branch.name === worktree.branch && <Icon name="check" />
                )}
              </BranchMenuItem>
            )) : (
              <EmptyDescription className="muted menu-note">{t.header.noLocalBranches}</EmptyDescription>
            )}
        </CollapsibleContent>
      </Collapsible>
      <Collapsible className="branch-group-section" open={expandedSections.remote} onOpenChange={() => onToggleSection('remote')}>
        <CollapsibleTrigger className="branch-group-toggle">
          <span className="row"><RotatingChevron open={expandedSections.remote} /><span>{t.header.remoteBranches}</span></span>
          <span className="branch-group-count muted small">{remoteBranches.length}</span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <RemoteBranchTree
            repository={repository}
            branchUsage={branchUsage}
            worktree={worktree}
            repoWorktrees={repoWorktrees}
            branchDisabled={branchDisabled}
            onSwitchWorktree={(worktreeId) => {
              onCloseDrawer();
              onSwitchWorktree(worktreeId);
            }}
            onSubmitBranch={onSubmitBranch}
          />
        </CollapsibleContent>
      </Collapsible>
      {repoWorktrees.length > 1 && (
        <Collapsible className="branch-group-section" open={expandedSections.worktree} onOpenChange={() => onToggleSection('worktree')}>
          <CollapsibleTrigger className="branch-group-toggle">
            <span className="row"><RotatingChevron open={expandedSections.worktree} /><span>{t.header.worktrees}</span></span>
            <span className="branch-group-count muted small">{repoWorktrees.length}</span>
          </CollapsibleTrigger>
          <CollapsibleContent className="branch-group-list" data-branch-group="worktree">
              {repoWorktrees.map((tree) => (
                <Button
                  className="branch-item"
                  key={tree.worktreeId}
                  aria-pressed={tree.worktreeId === worktree.worktreeId}
                  onClick={() => {
                    onCloseDrawer();
                    onSwitchWorktree(tree.worktreeId);
                  }}
                >
                  <span className="row min-width-zero branch-item-main">
                    <span className={`status-dot status-${tree.sessionStatus}`} />
                    <span className="mono truncate">{tree.label}</span>
                    <span className="mono muted small truncate">{tree.detached ? t.common.detachedHead : tree.branch}</span>
                  </span>
                  <span className="branch-item-meta">
                    {tree.readError ? t.header.worktreeUnavailable : tree.files.length ? t.header.worktreeChangesCount(tree.files.length) : t.header.worktreeClean}
                  </span>
                </Button>
              ))}
          </CollapsibleContent>
        </Collapsible>
      )}
    </m.div>
  );
}
