import { useMemo, useState, type ReactNode } from 'react';
import type { GitBranchAction } from '../../../../shared/git-branch-protocol';
import type { GitRemoteBranch } from '../../../../shared/git-read-protocol';
import type { PersistedBranchUsage } from '../../../../shared/workbench-persistence-protocol';
import { useI18n } from '../../../i18n';
import { Icon } from '../../../ui/controls';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../../ui/shadcn/collapsible';
import { EmptyDescription } from '../../../ui/shadcn/empty';
import { compareBranchUsage } from '../state/navigationUsage';
import type { Repository, Worktree } from '../state/workbench';
import { BranchMenuItem } from './BranchMenuItem';
import { buildRemoteBranchTree, containsLocalBranch, type RemoteBranchTreeNodes } from './remoteBranchGroups';

const EMPTY_BRANCHES: readonly GitRemoteBranch[] = [];

interface Props {
  repository?: Repository;
  branchUsage?: readonly PersistedBranchUsage[];
  worktree: Worktree;
  repoWorktrees: readonly Worktree[];
  branchDisabled: boolean;
  onSwitchWorktree(worktreeId: string): void;
  onSubmitBranch(kind: GitBranchAction, branch: string): Promise<boolean>;
}

export function RemoteBranchTree({ repository, branchUsage, worktree, repoWorktrees, branchDisabled, onSwitchWorktree, onSubmitBranch }: Props) {
  const { t } = useI18n();
  const remoteBranches = repository?.remoteBranches ?? EMPTY_BRANCHES;
  const roots = useMemo(() => buildRemoteBranchTree(
    remoteBranches, branchUsage?.length ? compareBranchUsage(branchUsage) : undefined,
  ), [remoteBranches, branchUsage]);
  const localBranches = useMemo(() => new Map(repository?.branches.map((branch) => [branch.name, branch])), [repository?.branches]);
  const currentBranch = worktree.detached ? undefined : worktree.branch;

  function renderBranch(remoteBranch: GitRemoteBranch, label: string, depth: number) {
    const local = localBranches.get(remoteBranch.localName);
    const existingWorktreeId = local?.worktreeId;
    const isCurrent = currentBranch === remoteBranch.localName;
    return (
      <BranchMenuItem
        className="remote-branch-leaf"
        label={label}
        depth={depth}
        title={remoteBranch.name}
        aria-label={remoteBranch.name}
        aria-pressed={isCurrent}
        disabled={!existingWorktreeId && branchDisabled}
        onClick={() => {
          if (existingWorktreeId) onSwitchWorktree(existingWorktreeId);
          else if (local) void onSubmitBranch('switchBranch', local.name);
          else void onSubmitBranch('checkoutRemoteBranch', remoteBranch.name);
        }}
      >
        {existingWorktreeId && existingWorktreeId !== worktree.worktreeId ? (
          <span className="branch-item-meta truncate">
            {t.header.jumpToWorktree(repoWorktrees.find((tree) => tree.worktreeId === existingWorktreeId)?.label ?? '')}
          </span>
        ) : isCurrent ? <Icon name="check" /> : (
          <span className="branch-item-meta branch-item-hover">{local ? t.header.switchAction : t.header.checkoutAction}</span>
        )}
      </BranchMenuItem>
    );
  }

  return (
    <div className="branch-group-list" data-branch-group="remote">
      {roots.size > 0 ? (
        <BranchTreeLevel nodes={roots} depth={0} currentBranch={currentBranch} renderBranch={renderBranch} />
      ) : <EmptyDescription className="muted menu-note">{t.header.noRemoteBranches}</EmptyDescription>}
    </div>
  );
}

interface BranchTreeLevelProps {
  nodes: RemoteBranchTreeNodes;
  depth: number;
  currentBranch: string | undefined;
  collapsible?: boolean;
  renderBranch(branch: GitRemoteBranch, label: string, depth: number): ReactNode;
}

function BranchTreeLevel({ nodes, depth, currentBranch, renderBranch, collapsible = false }: BranchTreeLevelProps) {
  const items = Array.from(nodes, ([key, node]) => node.kind === 'folder' ? (
    <BranchFolder key={key} label={node.label} nodes={node.children} depth={depth} currentBranch={currentBranch} renderBranch={renderBranch} />
  ) : <li key={key}>{renderBranch(node.branch, node.label, depth)}</li>);
  return collapsible
    ? <CollapsibleContent render={<ul />} className="remote-branch-tree">{items}</CollapsibleContent>
    : <ul className="remote-branch-tree">{items}</ul>;
}

function BranchFolder({ label, nodes, depth, currentBranch, renderBranch }: BranchTreeLevelProps & { label: string }) {
  const [expanded, setExpanded] = useState(() => depth === 0 || (currentBranch !== undefined && containsLocalBranch(nodes, currentBranch)));
  return (
    <Collapsible render={<li />} open={expanded} onOpenChange={setExpanded}>
      <CollapsibleTrigger render={<BranchMenuItem className="remote-branch-folder" label={label} depth={depth} expanded={expanded} />} />
      <BranchTreeLevel nodes={nodes} depth={depth + 1} currentBranch={currentBranch} renderBranch={renderBranch} collapsible />
    </Collapsible>
  );
}
