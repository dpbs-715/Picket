import { useRef } from 'react';
import { useI18n } from '../../../i18n';
import { Icon, IconButton } from '../../../ui/controls';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../../ui/shadcn/dropdown-menu';
import type { RepositoryMenuActions } from '../hooks/useRepositoryMenuActions';
import { targetOf, type Repository, type Worktree } from '../state/workbench';

export function RepositoryRowActions({ repository, worktree, actions, onClose }: {
  repository: Pick<Repository, 'id' | 'name'>;
  worktree: Worktree | undefined;
  actions: RepositoryMenuActions;
  onClose(): void;
}) {
  const { locale, t } = useI18n();
  const copy = t.repositoryMenu;
  const removal = actions.removal?.kind === 'removing' ? actions.removal : undefined;
  const removingThisRepository = removal?.repositoryId === repository.id;
  const label = copy.actions(repository.name);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);

  async function perform(action: () => Promise<void>, failure: string, receipt?: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    onClose();
    try {
      await action();
      if (receipt) actions.notify(receipt, undefined, { tone: 'success' });
    } catch (error) {
      actions.notify(!receipt && error instanceof Error && error.message ? error.message : failure);
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger render={<IconButton
        ref={triggerRef}
        icon={removingThisRepository ? 'loader' : 'more'}
        label={label}
        title={removingThisRepository ? copy.removing : undefined}
        busy={removingThisRepository}
        className="repository-row-more"
      />} />
      <DropdownMenuContent className="popover repository-row-actions" align="center" side="left" aria-label={label} finalFocus={triggerRef}>
        <DropdownMenuItem disabled={removingThisRepository || !worktree || !actions.openInFinder} onClick={() => {
          if (worktree && actions.openInFinder) {
            void perform(() => actions.openInFinder!({ target: targetOf(worktree), locale }), copy.openInFinderFailed);
          }
        }}>
          <Icon name="folder" />{copy.openInFinder}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={removingThisRepository || !worktree?.path} onClick={() => {
          if (worktree?.path) void perform(async () => navigator.clipboard.writeText(worktree.path), copy.copyPathFailed, copy.copiedPath);
        }}>
          <Icon name="copy" />{copy.copyPath}
        </DropdownMenuItem>
        {actions.remove && <>
          <DropdownMenuSeparator className="repository-row-action-separator" />
          <DropdownMenuItem disabled={removal !== undefined} onClick={() => {
            onClose();
            actions.remove?.(repository, locale);
          }}>
            <Icon name="close" />{copy.remove}
          </DropdownMenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
