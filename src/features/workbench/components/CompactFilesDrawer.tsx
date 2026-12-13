import { useId, useMemo, useRef, useState, type RefObject } from 'react';
import { useI18n } from '../../../i18n';
import { RotatingChevron } from '../../../ui/controls';
import { MOTION_DURATION, MOTION_EASE, m, useInstantMotion } from '../../../ui/motion';
import { Badge } from '../../../ui/shadcn/badge';
import { Checkbox } from '../../../ui/shadcn/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../../ui/shadcn/collapsible';
import { FieldLabel } from '../../../ui/shadcn/field';
import { changeSelection, splitPath, type Change, type Worktree } from '../state/workbench';
import { FileName } from './ChangeFileRow';
import { ChangesEmptyState } from './ChangesEmptyState';
import { SubmoduleChanges } from './SubmoduleChanges';
import {
  ROW_HEIGHT_COMPACT_FILE_PX,
  VIRTUALIZE_ROW_THRESHOLD,
  compactFileIndices,
  useVirtualScroll,
} from './changesPanelVirtual';

function CompactFiles({ files, selectedIdSet, drawerRef, onSelect }: {
  files: readonly Change[];
  selectedIdSet: ReadonlySet<string>;
  drawerRef: RefObject<HTMLDivElement | null>;
  onSelect(fileId: string): void;
}) {
  const { t } = useI18n();
  const groupRef = useRef<HTMLDivElement>(null);
  const groupId = useId();
  const virtualized = files.length > VIRTUALIZE_ROW_THRESHOLD;
  const { scrollTop, viewportHeight } = useVirtualScroll(drawerRef, virtualized, groupRef);
  const [focused, setFocused] = useState<{ id: string; index: number } | null>(null);
  const focusedIndex = useMemo(() => {
    if (!focused) return -1;
    return files[focused.index]?.id === focused.id ? focused.index : files.findIndex((file) => file.id === focused.id);
  }, [files, focused]);
  const indices = compactFileIndices(files.length, scrollTop, viewportHeight, focusedIndex);
  const rows = [];
  let nextIndex = 0;
  for (const index of indices) {
    if (index > nextIndex) {
      const height = (index - nextIndex) * ROW_HEIGHT_COMPACT_FILE_PX;
      rows.push(<div key={`gap:${index}`} className="virtual-spacer" style={{ height }} aria-hidden="true" />);
    }
    nextIndex = index + 1;
    const file = files[index];
    const conflicted = file.status === 'U';
    const statusId = `${groupId}-status-${index}`;
    const { directory, name } = splitPath(file.path);
    rows.push(
      <FieldLabel
        key={`file:${file.id}`}
        className={`compact-file-row${file.localKeep ? ' compact-keep-row' : ''}${conflicted ? ' conflicted' : ''}`}
        data-file-path={file.path}
        title={file.path}
        style={{ height: ROW_HEIGHT_COMPACT_FILE_PX }}
        onFocus={() => setFocused({ id: file.id, index })}
      >
        <Checkbox
          className="file-checkbox"
          checked={selectedIdSet.has(file.id)}
          aria-label={t.changes.selectFile(file.path)}
          aria-describedby={statusId}
          onCheckedChange={() => onSelect(file.id)}
        />
        <span id={statusId} className={`git-status git-${file.status}`} role="img" aria-label={t.changes.gitStatus(file.status)}>
          {conflicted ? '!' : file.status}
        </span>
        <FileName name={name} />
        {directory && <span className="file-directory mono truncate">{directory}</span>}
        {file.submodule && <Badge className="file-badge muted">{t.changes.submoduleBadge}</Badge>}
        {conflicted
          ? <Badge className="file-badge danger">{t.changes.conflictBadge}</Badge>
          : file.range.kind === 'partial' && <Badge className="file-badge warning">{t.changes.partialStagedBadge}</Badge>}
      </FieldLabel>,
    );
  }
  return (
    <div
      ref={groupRef}
      data-virtualized={virtualized || undefined}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null); }}
    >
      {rows}
    </div>
  );
}

export function CompactFilesDrawer({ id, worktree, localKeepOpen, onToggleLocalKeep, onSelect }: {
  id: string;
  worktree: Worktree;
  localKeepOpen: boolean;
  onToggleLocalKeep(): void;
  onSelect(fileId: string): void;
}) {
  const { t } = useI18n();
  const instantMotion = useInstantMotion();
  const drawerRef = useRef<HTMLDivElement>(null);
  const { normal, kept, selectedIdSet, keptConflicts } = changeSelection(worktree);

  return (
    <m.div
      ref={drawerRef}
      key="drawer-files"
      id={id}
      className="compact-drawer compact-files-drawer scroll-area"
      role="region"
      aria-label={t.compact.filesDrawerLabel}
      initial={instantMotion ? false : { opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE }}
    >
      <div className="compact-files-content">
        <SubmoduleChanges paths={worktree.submoduleChanges} />
        {normal.length === 0 && kept.length > 0 && !worktree.submoduleChanges?.length && (
          <ChangesEmptyState kind="local-keep-only" inline />
        )}
        <CompactFiles drawerRef={drawerRef} files={normal} selectedIdSet={selectedIdSet} onSelect={onSelect} />
        {kept.length > 0 && (
          <Collapsible className="compact-keep-group" open={localKeepOpen} onOpenChange={onToggleLocalKeep}>
            <CollapsibleTrigger className="compact-keep-toggle">
              <span className="row min-width-zero">
                <RotatingChevron open={localKeepOpen} />
                <span className="truncate">{t.changes.localKeepTitle}</span>
                {keptConflicts > 0 && (
                  <Badge className="local-keep-conflict-badge danger">{t.changes.localKeepConflicts(keptConflicts)}</Badge>
                )}
              </span>
              <Badge className="muted small mono">{kept.length}</Badge>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <CompactFiles drawerRef={drawerRef} files={kept} selectedIdSet={selectedIdSet} onSelect={onSelect} />
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </m.div>
  );
}
