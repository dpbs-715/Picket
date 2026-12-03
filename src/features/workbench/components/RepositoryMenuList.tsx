import { useEffect } from 'react';
import { requestTrayRefresh } from '../../../desktop/tray';
import { useI18n } from '../../../i18n';
import { Icon } from '../../../ui/controls';
import { Button } from '../../../ui/shadcn/button';
import { EmptyDescription } from '../../../ui/shadcn/empty';
import type { Repository, WorkbenchState } from '../state/workbench';

export function RepositoryMenuList({ state, onSwitch }: {
  state: Pick<WorkbenchState, 'activeWorktreeId' | 'repositories' | 'worktrees'>;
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
        <RepositoryMenuItem key={repository.id} state={state} repository={repository} onSwitch={onSwitch} />
      ))}
      {!hasRepositories && <EmptyDescription className="muted menu-note">{t.header.noRepositoriesOpened}</EmptyDescription>}
    </div>
  );
}

function RepositoryMenuItem({ state, repository, onSwitch }: {
  state: Pick<WorkbenchState, 'activeWorktreeId' | 'worktrees'>;
  repository: Repository;
  onSwitch(worktreeId: string): void;
}) {
  const { t } = useI18n();
  const worktrees = state.worktrees.filter((tree) => tree.repositoryId === repository.id);
  const target = worktrees.find((tree) => tree.worktreeId === state.activeWorktreeId) ?? worktrees[0];
  const branch = target?.detached ? t.common.detachedHead : target?.branch;
  const isCurrent = !!target && target.worktreeId === state.activeWorktreeId;
  const hasChanges = !!target && !target.readError && (
    target.files.some((file) => !file.localKeep)
    || target.submoduleChanges?.some((path) => !repository.localKeepPaths?.includes(path))
  );

  return (
    <Button
      className="repository-menu-item"
      aria-pressed={isCurrent}
      onClick={() => { if (target) onSwitch(target.worktreeId); }}
    >
      <span className="repository-menu-copy">
        <span className="repository-menu-name mono truncate" title={repository.name}>{repository.name}</span>
        {branch && <span className="repository-menu-branch mono small truncate" title={branch}>{branch}</span>}
      </span>
      <span className="repository-menu-markers">
        {hasChanges && (
          <span className="repository-menu-dirty status-dot" role="img" aria-label={t.header.repositoryHasChanges} title={t.header.repositoryHasChanges} />
        )}
        {isCurrent && <Icon name="check" className="repository-menu-current" />}
      </span>
    </Button>
  );
}
