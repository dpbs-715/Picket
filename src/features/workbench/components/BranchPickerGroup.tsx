import type { ReactNode } from 'react';
import { RotatingChevron } from '../../../ui/controls';
import { AnimatedCollapsibleContent, Collapsible, CollapsibleTrigger } from '../../../ui/shadcn/collapsible';

export type BranchSection = 'local' | 'remote' | 'worktree';

export function BranchPickerGroup({ section, label, count, open, onSetOpen, searching, children }: {
  section: BranchSection;
  label: string;
  count: number;
  open: boolean;
  onSetOpen(open: boolean): void;
  searching: boolean;
  children: ReactNode;
}) {
  return <Collapsible className="branch-group-section" open={searching || open} onOpenChange={onSetOpen}>
    <CollapsibleTrigger className="branch-group-toggle" disabled={searching}>
      <span className="row"><RotatingChevron open={searching || open} /><span className="truncate">{label}</span></span>
      <span className="branch-group-count">{count}</span>
    </CollapsibleTrigger>
    <AnimatedCollapsibleContent>
      <div className="branch-group-list" data-branch-group={section}>{children}</div>
    </AnimatedCollapsibleContent>
  </Collapsible>;
}
