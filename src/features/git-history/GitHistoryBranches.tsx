import type { GitHistoryRef, GitHistoryScope } from '../../../shared/git-history-protocol';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/controls';
import { Badge } from '../../ui/shadcn/badge';
import { Button } from '../../ui/shadcn/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../ui/shadcn/collapsible';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger } from '../../ui/shadcn/select';
import type { RefObject } from 'react';

export interface GitHistoryBranchesProps {
  refs: GitHistoryRef[];
  headRef: string | null;
  scope: GitHistoryScope;
  onSelect(scope: GitHistoryScope): void;
}

const HEAD = '@head';

export function GitHistoryBranches({ refs, headRef, scope, onSelect }: GitHistoryBranchesProps) {
  const { t: { gitHistory: t } } = useI18n();
  const local = refs.filter((ref) => ref.kind === 'local');
  const remote = refs.filter((ref) => ref.kind === 'remote');
  const currentBranch = headRef?.replace(/^refs\/heads\//, '');

  function branchGroup(branches: GitHistoryRef[], title: string, open = false) {
    return branches.length > 0 && (
      <Collapsible className="git-history-branch-group" defaultOpen={open}>
        <CollapsibleTrigger className="git-history-branch-toggle">
          <Icon name="right" />{title}
        </CollapsibleTrigger>
        <CollapsibleContent>
          {branches.map((ref) => (
            <Button key={ref.fullName} className="git-history-branch-item" title={ref.name}
              aria-pressed={scope.kind === 'branch' && scope.name === ref.fullName}
              onClick={() => onSelect({ kind: 'branch', name: ref.fullName })}>
              <Icon name="branch" /><span className="truncate">{ref.name}</span>
            </Button>
          ))}
        </CollapsibleContent>
      </Collapsible>
    );
  }

  return (
    <aside className="git-history-branches" aria-label={t.branches}>
      <h2 className="git-history-heading">{t.branches}</h2>
      <div className="git-history-scroll git-history-branch-scroll">
        <Button className="git-history-branch-item" aria-pressed={scope.kind === 'head'}
          onClick={() => onSelect({ kind: 'head' })} title={currentBranch}>
          <Icon name="branch" />
          <span className="truncate">{currentBranch || t.currentBranch}</span>
          {currentBranch && <Badge className="git-history-head-marker">HEAD</Badge>}
        </Button>
        {branchGroup(local, t.localBranches, true)}
        {branchGroup(remote, t.remoteBranches)}
      </div>
    </aside>
  );
}

export function GitHistoryBranchSelect({ refs, headRef, scope, onSelect, container }: GitHistoryBranchesProps & {
  container: RefObject<HTMLDivElement | null>;
}) {
  const { t: { gitHistory: t } } = useI18n();
  const current = headRef?.replace(/^refs\/heads\//, '');
  const headLabel = current ? `${current} · HEAD` : t.currentBranch;
  const selectedRef = scope.kind === 'branch' ? refs.find((ref) => ref.fullName === scope.name) : undefined;
  const missingBranch = scope.kind === 'branch' && !selectedRef ? scope.name.replace(/^refs\/(?:heads|remotes)\//, '') : null;
  const selectedLabel = selectedRef?.name ?? missingBranch ?? headLabel;

  function branchGroup(kind: GitHistoryRef['kind'], label: string) {
    const branches = refs.filter((ref) => ref.kind === kind);
    if (!branches.length) return null;
    return (
      <SelectGroup>
        <SelectLabel>{label}</SelectLabel>
        {branches.map((ref) => (
          <SelectItem key={ref.fullName} value={ref.fullName} data-history-ref={ref.fullName} title={ref.name}>
            {ref.name}
          </SelectItem>
        ))}
      </SelectGroup>
    );
  }

  return (
    <Select<string> modal={false} value={scope.kind === 'head' ? HEAD : scope.name}
      onValueChange={(ref) => {
        if (ref !== null) onSelect(ref === HEAD ? { kind: 'head' } : { kind: 'branch', name: ref });
      }}>
      <SelectTrigger className="git-history-branch-select" aria-label={t.branches} title={selectedLabel}>
        {selectedLabel}
      </SelectTrigger>
      <SelectContent container={container} aria-label={t.branches}>
        <SelectItem value={HEAD} data-history-ref={HEAD}>{headLabel}</SelectItem>
        {branchGroup('local', t.localBranches)}
        {branchGroup('remote', t.remoteBranches)}
        {scope.kind === 'branch' && missingBranch && (
          <SelectItem value={scope.name} disabled>{missingBranch}</SelectItem>
        )}
      </SelectContent>
    </Select>
  );
}
