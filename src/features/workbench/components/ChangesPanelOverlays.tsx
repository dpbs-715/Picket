import { useI18n } from '../../../i18n';
import { Badge } from '../../../ui/shadcn/badge';
import { ContextMenu, ContextMenuItem } from '../../../ui/shadcn/context-menu';
import type { ContextMenuState, DragState } from './changesPanelSelection';

interface ChangesPanelOverlaysProps {
  contextMenu: ContextMenuState | null;
  dragState: DragState | null;
  onDismissContextMenu(): void;
  onToggleLocalKeep(): void;
}

export function ChangesPanelOverlays({
  contextMenu,
  dragState,
  onDismissContextMenu,
  onToggleLocalKeep,
}: ChangesPanelOverlaysProps) {
  const { t } = useI18n();

  return (
    <>
      {contextMenu && (
        <ContextMenu
          point={contextMenu}
          onDismiss={onDismissContextMenu}
          aria-label={contextMenu.paths.length > 1
            ? t.changes.batchFileActionsMenuLabel(contextMenu.paths.length)
            : t.changes.fileActionsMenuLabel(contextMenu.primaryPath)}
          className="popover file-context-menu"
        >
          <ContextMenuItem onClick={onToggleLocalKeep}>
            <span>{contextMenu.isLocalKeep ? t.changes.moveBackToChangesAction : t.changes.keepLocallyAction}</span>
            {contextMenu.paths.length > 1 && <Badge className="dynamic-count">{contextMenu.paths.length}</Badge>}
          </ContextMenuItem>
        </ContextMenu>
      )}
      {dragState && (
        <div
          className="file-drag-ghost mono"
          aria-hidden="true"
          style={{
            left: `${dragState.clientX + 12}px`,
            top: `${dragState.clientY + 12}px`,
          }}
        >
          <span className="truncate">{dragState.name}</span>
          {dragState.paths.length > 1 && (
            <Badge className="dynamic-count">+{dragState.paths.length - 1}</Badge>
          )}
        </div>
      )}
    </>
  );
}
