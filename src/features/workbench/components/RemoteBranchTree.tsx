import { useMemo, useState, type ReactNode } from 'react';
import type { GitRemoteBranch } from '../../../../shared/git-read-protocol';
import type { PersistedBranchUsage } from '../../../../shared/workbench-persistence-protocol';
import { useI18n } from '../../../i18n';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../../ui/shadcn/collapsible';
import { EmptyDescription } from '../../../ui/shadcn/empty';
import { compareBranchUsage } from '../state/navigationUsage';
import { BranchMenuItem } from './BranchMenuItem';
import { buildRemoteBranchTree, containsLocalBranch, type RemoteBranchTreeNodes } from './remoteBranchGroups';

interface Props {
  branches: readonly GitRemoteBranch[];
  remotes: readonly string[];
  searching: boolean;
  branchUsage?: readonly PersistedBranchUsage[];
  currentBranch?: string;
  renderBranch: BranchTreeLevelProps['renderBranch'];
}

export function RemoteBranchTree({ branches, remotes, searching, branchUsage, currentBranch, renderBranch }: Props) {
  const { t } = useI18n();
  const roots = useMemo(() => buildRemoteBranchTree(
    branches, branchUsage?.length ? compareBranchUsage(branchUsage) : undefined, remotes,
  ), [branches, branchUsage, remotes]);

  return roots.size > 0
    ? <BranchTreeLevel nodes={roots} depth={0} currentBranch={currentBranch} renderBranch={renderBranch} searching={searching} />
    : <EmptyDescription className="muted menu-note">{t.header.noRemoteBranches}</EmptyDescription>;
}

interface BranchTreeLevelProps {
  nodes: RemoteBranchTreeNodes;
  depth: number;
  currentBranch: string | undefined;
  collapsible?: boolean;
  renderBranch(branch: GitRemoteBranch, label: string, depth: number): ReactNode;
  searching: boolean;
}

function BranchTreeLevel({ nodes, depth, currentBranch, renderBranch, searching, collapsible = false }: BranchTreeLevelProps) {
  const items = Array.from(nodes, ([key, node]) => node.kind === 'folder' ? (
    <BranchFolder key={key} label={node.label} nodes={node.children} depth={depth} currentBranch={currentBranch} renderBranch={renderBranch} searching={searching} />
  ) : <li key={key}>{renderBranch(node.branch, node.label, depth)}</li>);
  return collapsible
    ? <CollapsibleContent render={<ul />} className="remote-branch-tree">{items}</CollapsibleContent>
    : <ul className="remote-branch-tree">{items}</ul>;
}

function BranchFolder({ label, nodes, depth, currentBranch, renderBranch, searching }: BranchTreeLevelProps & { label: string }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(() => depth === 0 || (currentBranch !== undefined && containsLocalBranch(nodes, currentBranch)));
  const open = searching || expanded;
  return (
    <Collapsible render={<li />} open={open} onOpenChange={setExpanded}>
      <CollapsibleTrigger disabled={searching} render={<BranchMenuItem className="remote-branch-folder" label={label} depth={depth} expanded={open} />} />
      {nodes.size > 0 ? <BranchTreeLevel nodes={nodes} depth={depth + 1} currentBranch={currentBranch} renderBranch={renderBranch} searching={searching} collapsible />
        : <CollapsibleContent className="remote-empty-folder"><EmptyDescription className="muted menu-note">{t.header.noRemoteBranches}</EmptyDescription></CollapsibleContent>}
    </Collapsible>
  );
}
