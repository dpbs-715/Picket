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

function branchOptions({ refs, headRef, scope }: GitHistoryBranchesProps) {
  return {
    currentBranch: headRef?.replace(/^refs\/heads\//, ''),
    selected: scope.kind === 'head' || scope.name === headRef ? HEAD : scope.name,
    local: refs.filter((ref) => ref.kind === 'local' && ref.fullName !== headRef),
    remote: refs.filter((ref) => ref.kind === 'remote'),
  };
}

export function GitHistoryBranches(props: GitHistoryBranchesProps) {
  const { t: { gitHistory: t } } = useI18n();
  const { onSelect } = props;
  const { local, remote, currentBranch, selected } = branchOptions(props);

  function branchGroup(branches: GitHistoryRef[], title: string, open = false) {
    return branches.length > 0 && (
      <Collapsible className="git-history-branch-group" defaultOpen={open}>
        <CollapsibleTrigger className="git-history-branch-toggle">
          <Icon name="right" />{title}
        </CollapsibleTrigger>
        <CollapsibleContent>
          {branches.map((ref) => (
            <Button key={ref.fullName} className="git-history-branch-item" title={ref.name}
              aria-pressed={selected === ref.fullName}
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
        <Button className="git-history-branch-item" aria-pressed={selected === HEAD}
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

export function GitHistoryBranchSelect(props: GitHistoryBranchesProps & {
  container: RefObject<HTMLDivElement | null>;
}) {
  const { t: { gitHistory: t } } = useI18n();
  const { refs, onSelect, container } = props;
  const { local, remote, currentBranch, selected } = branchOptions(props);
  const headLabel = currentBranch ? `${currentBranch} · HEAD` : t.currentBranch;
  const selectedRef = selected === HEAD ? undefined : refs.find((ref) => ref.fullName === selected);
  const missingBranch = selected !== HEAD && !selectedRef ? selected.replace(/^refs\/(?:heads|remotes)\//, '') : null;
  const selectedLabel = selectedRef?.name ?? missingBranch ?? headLabel;

  function branchGroup(branches: GitHistoryRef[], label: string) {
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
    <Select<string> modal={false} value={selected}
      onValueChange={(ref) => {
        if (ref !== null) onSelect(ref === HEAD ? { kind: 'head' } : { kind: 'branch', name: ref });
      }}>
      <SelectTrigger className="git-history-branch-select" aria-label={t.branches} title={selectedLabel}>
        {selectedLabel}
      </SelectTrigger>
      <SelectContent container={container} aria-label={t.branches}>
        <SelectItem value={HEAD} data-history-ref={HEAD}>{headLabel}</SelectItem>
        {branchGroup(local, t.localBranches)}
        {branchGroup(remote, t.remoteBranches)}
        {missingBranch && (
          <SelectItem value={selected} disabled>{missingBranch}</SelectItem>
        )}
      </SelectContent>
    </Select>
  );
}
