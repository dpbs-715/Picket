import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../../i18n';
import { Icon, IconButton } from '../../../ui/controls';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../../../ui/shadcn/dropdown-menu';
import type { RepositoryMenuActions } from '../hooks/useRepositoryMenuActions';
import { targetOf, type Worktree } from '../state/workbench';

interface DirectoryActionMenuProps {
  row: ReactNode;
  kind: 'repository' | 'worktree';
  current: boolean;
  label: string;
  worktree?: Worktree;
  actions?: RepositoryMenuActions;
  removing?: boolean;
  removal?: { label: string; disabled: boolean; select(): void };
  onClose(): void;
}

export function DirectoryActionMenu({ row, kind, current, label, worktree, actions, removing, removal, onClose }: DirectoryActionMenuProps) {
  const { locale, t } = useI18n();
  const triggerId = useId();
  const copy = t.repositoryMenu;
  const [open, setOpen] = useState(false);
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const anchor = useMemo(() => point ? { getBoundingClientRect: () => DOMRect.fromRect(point) } : undefined, [point]);
  const inFlight = useRef(false);
  const origin = useRef<HTMLElement | null>(null);
  const available = !!actions || !!removal;

  function openAt(x: number, y: number, target: EventTarget | null) {
    origin.current = target instanceof Element ? target.closest('button') : null;
    setPoint({ x, y });
    setOpen(true);
  }

  async function perform(action: () => Promise<void>, failure: string, receipt?: string) {
    if (!actions || inFlight.current) return;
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

  return <div className={kind === 'repository' ? 'repository-menu-row' : 'branch-worktree-row'} data-current={current || undefined}
    onContextMenu={(event) => {
      if (!available || !(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      openAt(event.clientX, event.clientY, event.target);
    }}
    onKeyDown={(event) => {
      if (!available || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))
        || !(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return;
      event.preventDefault();
      const rect = event.target.getBoundingClientRect();
      openAt(rect.left, rect.bottom, event.target);
    }}>
    {row}
    {available && <DropdownMenu modal={false} open={open} triggerId={triggerId} onOpenChange={(next, details) => {
      setOpen(next);
      if (!next) {
        if (point && details.reason === 'escape-key') origin.current?.focus({ preventScroll: true });
        setPoint(null);
      }
    }}>
      <DropdownMenuTrigger id={triggerId} render={<IconButton
        icon={removing ? 'loader' : 'more'} label={label} title={removing ? copy.removing : undefined}
        busy={removing} className="repository-row-more" />}
      />
      <DropdownMenuContent className="popover repository-row-actions" side="bottom" align="start"
        data-branch-picker-child={kind === 'worktree' ? '' : undefined} anchor={anchor} positionMethod={point ? 'fixed' : undefined}
        collisionAvoidance={{ align: 'shift', fallbackAxisSide: 'none' }} aria-label={label}>
        <DropdownMenuItem disabled={removing || !worktree || !actions?.openInFinder} onClick={() => {
          if (worktree && actions?.openInFinder) {
            void perform(() => actions.openInFinder!({ target: targetOf(worktree), locale }), copy.openInFinderFailed);
          }
        }}><Icon name="folder" />{copy.openInFinder}</DropdownMenuItem>
        <DropdownMenuItem disabled={removing || !worktree?.path || !actions} onClick={() => {
          if (worktree?.path) void perform(() => navigator.clipboard.writeText(worktree.path), copy.copyPathFailed, copy.copiedPath);
        }}><Icon name="copy" />{copy.copyPath}</DropdownMenuItem>
        {removal && <>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={removal.disabled} onClick={removal.select}>
            <Icon name={kind === 'repository' ? 'close' : 'trash'} />{removal.label}
          </DropdownMenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>}
  </div>;
}
