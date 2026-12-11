import type { ReactNode } from 'react';
import { useI18n } from '../../../i18n';
import type { RepositoryMenuActions } from '../hooks/useRepositoryMenuActions';
import type { Repository, Worktree } from '../state/workbench';
import { DirectoryActionMenu } from './DirectoryActionMenu';

export function RepositoryRowActions({ row, current, repository, worktree, actions, onClose }: {
  row: ReactNode;
  current: boolean;
  repository: Pick<Repository, 'id' | 'name'>;
  worktree: Worktree | undefined;
  actions?: RepositoryMenuActions;
  onClose(): void;
}) {
  const { locale, t } = useI18n();
  const removing = actions?.removal?.kind === 'removing' ? actions.removal : undefined;
  return <DirectoryActionMenu row={row} current={current} kind="repository"
    label={t.repositoryMenu.actions(repository.name)} worktree={worktree} actions={actions}
    removing={removing?.repositoryId === repository.id} onClose={onClose}
    removal={actions?.remove ? { label: t.repositoryMenu.remove, disabled: !!removing, select: () => {
      onClose();
      actions.remove?.(repository, locale);
    } } : undefined} />;
}
