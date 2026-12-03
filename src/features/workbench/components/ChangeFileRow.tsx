import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { useI18n } from '../../../i18n';
import { Icon } from '../../../ui/controls';
import { Badge } from '../../../ui/shadcn/badge';
import { Button } from '../../../ui/shadcn/button';
import { Checkbox } from '../../../ui/shadcn/checkbox';
import { splitPath, type Change, type Worktree } from '../state/workbench';
import { splitFileNameExt, treeGuideOffsets, treeIndentPx } from './changesPanelTree';
import { ROW_HEIGHT_LIST_FILE_PX } from './changesPanelVirtual';

export function FileName({ name }: { name: string }) {
  const { stem, ext } = splitFileNameExt(name);
  return (
    <span className="mono file-name">
      <span className="file-stem">{stem}</span>
      {ext && <span className="file-ext">{ext}</span>}
    </span>
  );
}

export function TriStateCheckbox(props: {
  checked: boolean;
  indeterminate: boolean;
  disabled?: boolean;
  label: string;
  onChange(): void;
}) {
  return (
    <Checkbox
      className="file-checkbox"
      checked={props.checked}
      indeterminate={props.indeterminate}
      disabled={props.disabled}
      aria-label={props.label}
      onCheckedChange={props.onChange}
    />
  );
}

interface ChangeFileRowProps {
  file: Change;
  worktree: Worktree;
  grouped?: boolean;
  treeDepth?: number;
  editorShort: string;
  isRowSelected: boolean;
  isDraggingThis: boolean;
  onSelect(fileId: string): void;
  onOpenFile(fileId: string): void;
  onPointerDown(event: ReactPointerEvent<HTMLDivElement>, file: Change, name: string): void;
  onContextMenu(event: ReactMouseEvent<HTMLDivElement> | ReactKeyboardEvent<HTMLDivElement>, file: Change): void;
  onRowClick(event: ReactMouseEvent<HTMLButtonElement>, file: Change): void;
  onRowDoubleClick(event: ReactMouseEvent<HTMLButtonElement>, file: Change): void;
  consumeSuppressedClick(event: { preventDefault(): void; stopPropagation(): void }): boolean;
}

export function ChangeFileRow({
  file,
  worktree,
  grouped = false,
  treeDepth,
  editorShort,
  isRowSelected,
  isDraggingThis,
  onSelect,
  onOpenFile,
  onPointerDown,
  onContextMenu,
  onRowClick,
  onRowDoubleClick,
  consumeSuppressedClick,
}: ChangeFileRowProps) {
  const { t } = useI18n();
  const { name, directory } = splitPath(file.path);
  const effectiveDepth = grouped ? (treeDepth ?? 1) : 0;
  const guideOffsets = grouped ? treeGuideOffsets(effectiveDepth) : [];
  const action = file.status === 'U'
    ? t.changes.ideActions.merge
    : file.range.kind === 'partial'
      ? t.changes.ideActions.stagedDiff
      : file.status === 'A'
        ? t.changes.ideActions.open
        : t.changes.ideActions.diff;

  return (
    <div
      className={`file-row ${grouped ? 'grouped' : ''} ${file.status === 'U' ? 'conflicted' : ''} ${file.localKeep ? 'local-keep-row' : ''} ${isRowSelected ? 'is-selected' : ''} ${isDraggingThis ? 'dragging' : ''}`}
      data-file-path={file.path}
      data-selected={isRowSelected ? 'true' : undefined}
      style={grouped ? { paddingLeft: `${treeIndentPx(effectiveDepth)}px` } : { height: ROW_HEIGHT_LIST_FILE_PX }}
      onPointerDown={(event) => onPointerDown(event, file, name)}
      onContextMenu={(event) => onContextMenu(event, file)}
      onKeyDown={(event) => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) onContextMenu(event, file);
      }}
      onClickCapture={(event) => {
        consumeSuppressedClick(event);
      }}
    >
      {guideOffsets.map((leftPx) => (
        <span key={leftPx} className="tree-guide" style={{ left: `${leftPx}px` }} aria-hidden="true" />
      ))}
      <Checkbox
        className="file-checkbox"
        checked={worktree.selectedIds.includes(file.id)}
        aria-label={t.changes.selectFile(file.path)}
        onCheckedChange={() => onSelect(file.id)}
      />
      <Button
        className="file-open"
        title={`${file.previousPath ? `${file.previousPath} → ` : ''}${file.path}`}
        onClick={(event) => onRowClick(event, file)}
        onDoubleClick={(event) => { if (!file.submodule) onRowDoubleClick(event, file); }}
      >
        <span className={`git-status git-${file.status}`} aria-label={t.changes.gitStatus(file.status)}>
          {file.status === 'U' ? '!' : file.status}
        </span>
        <span className="file-label">
          <span className="file-primary-line">
            <FileName name={name} />
            {file.submodule && <Badge className="file-badge muted">{t.changes.submoduleBadge}</Badge>}
            {file.status === 'U'
              ? <Badge className="file-badge danger">{t.changes.conflictBadge}</Badge>
              : file.range.kind === 'partial' && <Badge className="file-badge warning">{t.changes.partialStagedBadge}</Badge>}
          </span>
          {!grouped && <span className="mono file-directory truncate">{directory || t.changes.rootDirectory}</span>}
        </span>
        {!file.submodule && <span className="file-stats mono">
          {file.binary
            ? <span className="muted">{t.common.binary}</span>
            : <><span className="success">+{file.range.added}</span> <span className="danger">-{file.range.removed}</span></>}
        </span>}
      </Button>
      {!file.submodule && <Button
        className="file-hover file-diff-link"
        aria-label={`${editorShort} ${action}: ${file.path}`}
        tooltip={`${editorShort} ${action}`}
        onClick={(event) => {
          event.stopPropagation();
          if (consumeSuppressedClick(event)) return;
          onOpenFile(file.id);
        }}
        onDoubleClick={(event) => {
          event.stopPropagation();
        }}
      >
        {editorShort} {action}<Icon name="external" />
      </Button>}
    </div>
  );
}
