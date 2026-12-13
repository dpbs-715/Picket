import { useI18n } from '../../../i18n';
import { Icon } from '../../../ui/controls';
import { Button } from '../../../ui/shadcn/button';
import type { RepositoryMenuActions } from '../hooks/useRepositoryMenuActions';
import type { Worktree } from '../state/workbench';
import { DirectoryActionMenu } from './DirectoryActionMenu';

export function BranchPickerWorktree({ tree, current, directoryActions, onClose, onSwitch, onRemove }: {
  tree: Worktree;
  current: boolean;
  directoryActions?: RepositoryMenuActions;
  onClose(): void;
  onSwitch(): void;
  onRemove?(): void;
}) {
  const { t } = useI18n();
  const label = tree.detached ? t.common.detachedHead : tree.branch;
  const status = tree.readError ? t.header.worktreeUnavailable
    : tree.mergeInProgress ? t.localGit.mergePaused
    : tree.files.length ? t.header.worktreeChangesCount(tree.files.length) : t.header.worktreeClean;
  const statusTone = tree.mergeInProgress ? 'conflict' : tree.sessionStatus;
  return <DirectoryActionMenu kind="worktree" current={current} label={t.localGit.worktreeActions(tree.label)}
    worktree={tree} actions={directoryActions} onClose={onClose}
    removal={onRemove ? { label: t.localGit.removeWorktree, disabled: false, select: onRemove } : undefined}
    row={<Button className="branch-worktree-button" aria-current={current || undefined} aria-pressed={current} title={tree.path} onClick={onSwitch}>
      <Icon name={current ? 'check' : 'folder'} className="branch-worktree-icon" />
      <span className="branch-worktree-copy">
        <span className="branch-worktree-name truncate" title={tree.label}>{tree.label}</span>
        <span className="branch-worktree-detail">
          <Icon name="branch" />
          <span className="mono truncate" title={label}>{label}</span>
          <span className="branch-worktree-path mono truncate" title={tree.path}><bdi dir="ltr">{tree.path}</bdi></span>
        </span>
      </span>
      <span className="branch-worktree-state" title={status}>
        {statusTone !== 'idle' && <span className={`status-dot status-${statusTone}`} />}
        <span className="truncate">{status}</span>
      </span>
    </Button>} />;
}
