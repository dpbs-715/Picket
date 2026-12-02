import type { GitHistoryRef, GitHistoryScope } from '../../../shared/git-history-protocol';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/controls';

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
      <details className="git-history-branch-group" open={open || undefined}>
        <summary>{title}</summary>
        {branches.map((ref) => (
          <button key={ref.fullName} type="button" className="git-history-branch-item" title={ref.name}
            aria-pressed={scope.kind === 'branch' && scope.name === ref.fullName}
            onClick={() => onSelect({ kind: 'branch', name: ref.fullName })}>
            <Icon name="branch" /><span className="truncate">{ref.name}</span>
          </button>
        ))}
      </details>
    );
  }

  return (
    <aside className="git-history-branches" aria-label={t.branches}>
      <h2 className="git-history-heading">{t.branches}</h2>
      <div className="git-history-scroll git-history-branch-scroll">
        <button type="button" className="git-history-branch-item" aria-pressed={scope.kind === 'head'}
          onClick={() => onSelect({ kind: 'head' })} title={currentBranch}>
          <Icon name="branch" />
          <span className="truncate">{currentBranch || t.currentBranch}</span>
          {currentBranch && <span className="git-history-head-marker">HEAD</span>}
        </button>
        {branchGroup(local, t.localBranches, true)}
        {branchGroup(remote, t.remoteBranches)}
      </div>
    </aside>
  );
}

export function GitHistoryBranchSelect({ refs, headRef, scope, onSelect }: GitHistoryBranchesProps) {
  const { t: { gitHistory: t } } = useI18n();
  const current = headRef?.replace(/^refs\/heads\//, '');
  const options = (kind: GitHistoryRef['kind']) => refs.filter((ref) => ref.kind === kind).map((ref) => <option key={ref.fullName} value={ref.fullName}>{ref.name}</option>);
  const selected = scope.kind === 'head' ? HEAD : scope.name;
  return (
    <select className="git-history-branch-select" aria-label={t.branches} value={selected}
      onChange={(event) => {
        const value = event.currentTarget.value;
        onSelect(value === HEAD ? { kind: 'head' } : { kind: 'branch', name: value });
      }}>
      <option value={HEAD}>{current ? `${current} · HEAD` : t.currentBranch}</option>
      <optgroup label={t.localBranches}>{options('local')}</optgroup>
      <optgroup label={t.remoteBranches}>{options('remote')}</optgroup>
      {scope.kind === 'branch' && !refs.some((ref) => ref.fullName === selected) && (
        <option value={selected} disabled>{selected.replace(/^refs\/(?:heads|remotes)\//, '')}</option>
      )}
    </select>
  );
}
