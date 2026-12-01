import { useEffect } from 'react';
import { requestTrayRefresh } from '../../../desktop/tray';
import { useI18n } from '../../../i18n';
import type { Repository, WorkbenchState } from '../state/workbench';

export function RepositoryMenuList({ state, itemClassName, onSwitch }: {
  state: Pick<WorkbenchState, 'activeWorktreeId' | 'repositories' | 'worktrees'>;
  itemClassName?: string;
  onSwitch(worktreeId: string): void;
}) {
  const { t } = useI18n();
  const hasRepositories = state.repositories.length > 0;
  useEffect(() => {
    if (hasRepositories) void requestTrayRefresh().catch(() => {});
  }, [hasRepositories]);

  return (
    <div className="repository-menu-list scroll-area">
      {state.repositories.map((repository) => (
        <RepositoryMenuItem key={repository.id} state={state} repository={repository} className={itemClassName} onSwitch={onSwitch} />
      ))}
      {!hasRepositories && <p className="muted menu-note">{t.header.noRepositoriesOpened}</p>}
    </div>
  );
}

function RepositoryMenuItem({ state, repository, className, onSwitch }: {
  state: Pick<WorkbenchState, 'activeWorktreeId' | 'worktrees'>;
  repository: Repository;
  className?: string;
  onSwitch(worktreeId: string): void;
}) {
  const { t } = useI18n();
  const worktrees = state.worktrees.filter((tree) => tree.repositoryId === repository.id);
  const target = worktrees.find((tree) => tree.worktreeId === state.activeWorktreeId) ?? worktrees[0];
  const branch = target?.detached ? t.common.detachedHead : target?.branch;
  const hasChanges = !!target && !target.readError && (
    target.files.some((file) => !file.localKeep)
    || target.submoduleChanges?.some((path) => !repository.localKeepPaths?.includes(path))
  );

  return (
    <button
      type="button"
      className={className ? `repository-menu-item ${className}` : 'repository-menu-item'}
      aria-pressed={!!target && target.worktreeId === state.activeWorktreeId}
      onClick={() => { if (target) onSwitch(target.worktreeId); }}
    >
      <span className="repository-menu-name mono truncate" title={repository.name}>{repository.name}</span>
      {branch && <span className="repository-menu-branch mono small truncate" title={branch}>{branch}</span>}
      {hasChanges && (
        <span className="repository-menu-dirty status-dot" role="img" aria-label={t.header.repositoryHasChanges} title={t.header.repositoryHasChanges} />
      )}
    </button>
  );
}
