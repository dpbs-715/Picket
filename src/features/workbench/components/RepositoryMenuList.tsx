import { useEffect } from 'react';
import { requestTrayRefresh } from '../../../desktop/tray';
import { useI18n } from '../../../i18n';
import { Icon } from '../../../ui/controls';
import { Alert } from '../../../ui/shadcn/alert';
import { Button } from '../../../ui/shadcn/button';
import { EmptyDescription } from '../../../ui/shadcn/empty';
import type { RepositoryMenuActions } from '../hooks/useRepositoryMenuActions';
import { sortRepositoriesByUsage } from '../state/navigationUsage';
import type { Repository, WorkbenchState } from '../state/workbench';
import type { RepositoryPickerControls } from '../types';
import { RepositoryRowActions } from './RepositoryRowActions';
import './repository-menu.css';

type RepositoryMenuState = Pick<WorkbenchState, 'activeWorktreeId' | 'navigationUsage' | 'repositories' | 'worktrees'>;

export function RepositoryMenuList({ state, actions, repositoryPicker, onSwitch, onClose }: {
  state: RepositoryMenuState;
  actions?: RepositoryMenuActions;
  repositoryPicker: RepositoryPickerControls;
  onSwitch(worktreeId: string): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const repositories = sortRepositoriesByUsage(state.repositories, state.navigationUsage);
  const hasRepositories = repositories.length > 0;
  useEffect(() => {
    if (hasRepositories) void requestTrayRefresh().catch(() => {});
  }, [hasRepositories]);

  const menuActionDisabled = !!repositoryPicker.pending || actions?.removal?.kind === 'removing';
  const pickerDisabled = menuActionDisabled || repositoryPicker.locked;
  const rejection = actions?.removal?.kind === 'failed' ? actions.removal : undefined;
  const rejectedRepository = rejection && state.repositories.find((repo) => repo.id === rejection.repositoryId);
  return (
    <>
      <div className="repository-menu-list scroll-area">
        {repositories.map((repository) => (
          <RepositoryMenuItem
            key={repository.id}
            state={state}
            repository={repository}
            actions={actions}
            onSwitch={onSwitch}
            onClose={onClose}
          />
        ))}
        {!hasRepositories && <EmptyDescription className="muted menu-note">{t.header.noRepositoriesOpened}</EmptyDescription>}
      </div>
      {rejection && rejectedRepository && (
        <Alert className="repository-menu-error scroll-area">
          <Icon name="alertCircle" />
          <span>{t.repositoryMenu.removeRejected(rejectedRepository.name, rejection.message)}</span>
        </Alert>
      )}
      <div className="repository-menu-footer">
        <Button
          className="repository-menu-open"
          disabled={pickerDisabled}
          onClick={() => { onClose(); repositoryPicker.pick('openRepository'); }}
        >
          <Icon name="folder" />
          <span className="truncate">{t.header.openLocalRepository}</span>
        </Button>
        {repositoryPicker.clone && (
          <Button className="repository-menu-clone" disabled={menuActionDisabled}
            onClick={() => { onClose(); repositoryPicker.clone?.open(); }}>
            <Icon name="download" />
            <span className="truncate">{repositoryPicker.clone.label}</span>
          </Button>
        )}
        <Button
          className="repository-menu-create"
          disabled={pickerDisabled}
          onClick={() => { onClose(); repositoryPicker.pick('createLocalRepository'); }}
        >
          <Icon name="plus" />
          <span className="truncate">{t.header.createLocalRepository}</span>
        </Button>
      </div>
    </>
  );
}

function RepositoryMenuItem({ state, repository, actions, onSwitch, onClose }: {
  state: Pick<RepositoryMenuState, 'activeWorktreeId' | 'worktrees'>;
  repository: Repository;
  actions?: RepositoryMenuActions;
  onSwitch(worktreeId: string): void;
  onClose(): void;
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
    <div className="repository-menu-row" data-current={isCurrent || undefined}>
      <Button
        className="repository-menu-item"
        aria-pressed={isCurrent}
        onClick={() => { if (target) onSwitch(target.worktreeId); }}
      >
        {isCurrent && <Icon name="check" className="repository-menu-current" strokeWidth={2} />}
        <span className="repository-menu-copy">
          <RepositoryMenuLabel className="repository-menu-name" text={repository.name} />
          {branch && (
            <span className="repository-menu-branch">
              <Icon name="branch" />
              <RepositoryMenuLabel className="repository-menu-branch-label mono" text={branch} />
            </span>
          )}
        </span>
        {hasChanges && (
          <span className="repository-menu-dirty status-dot" role="img" aria-label={t.header.repositoryHasChanges} title={t.header.repositoryHasChanges} />
        )}
      </Button>
      {actions && <RepositoryRowActions
        repository={repository}
        worktree={target}
        actions={actions}
        onClose={onClose}
      />}
    </div>
  );
}

function RepositoryMenuLabel({ className, text }: { className: string; text: string }) {
  return (
    <span
      className={`${className} truncate`}
      onMouseEnter={({ currentTarget }) => {
        if (currentTarget.scrollWidth > currentTarget.clientWidth) currentTarget.title = text;
      }}
      onMouseLeave={({ currentTarget }) => currentTarget.removeAttribute('title')}
    >
      {text}
    </span>
  );
}
