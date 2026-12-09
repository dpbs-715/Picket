import { useMemo, useState } from 'react';
import { useI18n } from '../../../i18n';
import { Icon, IconButton, RotatingChevron } from '../../../ui/controls';
import { Badge } from '../../../ui/shadcn/badge';
import { Button } from '../../../ui/shadcn/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '../../../ui/shadcn/empty';
import { AnimatedCollapsibleContent, Collapsible, CollapsibleTrigger } from '../../../ui/shadcn/collapsible';
import { pendingPushText } from '../state/remoteStatus';
import {
  localKeepChanges,
  normalChanges,
  scopeSummary,
  selectedLocalKeepChanges,
  type Change,
  type Worktree,
} from '../state/workbench';
import type { RepositoryPickerControls } from '../types';
import { ChangeFileRow, TriStateCheckbox } from './ChangeFileRow';
import { ChangesPanelOverlays } from './ChangesPanelOverlays';
import { SubmoduleChanges } from './SubmoduleChanges';
import { WorktreeReadState } from './WorktreeReadState';
import { targetDropZone } from './changesPanelSelection';
import {
  buildDirectoryTree,
  collectVisibleTreePaths,
  formatDirectoryLabel,
  treeGuideOffsets,
  treeIndentPx,
  type DirectoryTreeNode,
} from './changesPanelTree';
import {
  VIRTUALIZE_ROW_THRESHOLD,
  computeVirtualWindow,
  flattenChangesForRender,
  useVirtualScroll,
  type VirtualChangeRow,
} from './changesPanelVirtual';
import { useChangesPanelInteractions } from './useChangesPanelInteractions';
import { useLocalKeepResize } from './useLocalKeepResize';

export {
  DRAG_AUTOSCROLL_EDGE_PX,
  LOCAL_KEEP_DEFAULT_HEIGHT_PX,
  LOCAL_KEEP_MIN_HEIGHT_PX,
  clampLocalKeepHeight,
  computeChangesDragScrollDelta,
  resolveContextMenuSelection,
  resolveRowSelectionOnClick,
  type DragAutoScrollOrigin,
} from './changesPanelSelection';
export {
  buildDirectoryTree,
  collectVisibleTreePaths,
  formatDirectoryLabel,
  splitFileNameExt,
  treeGuideOffsets,
  treeIndentPx,
  type DirectoryTreeNode,
} from './changesPanelTree';
export {
  VIRTUALIZE_OVERSCAN_ROWS,
  VIRTUALIZE_ROW_THRESHOLD,
  computeVirtualWindow,
  flattenChangesForRender,
  type VirtualChangeRow,
  type VirtualWindow,
} from './changesPanelVirtual';

interface Props {
  worktree?: Worktree;
  editorShort: string;
  repositoryPicker: RepositoryPickerControls;
  repositoryReadsAvailable: boolean;
  layoutMode?: 'idle' | 'peek' | 'hidden';
  peekHeightPx?: number | null;
  resizingDock?: boolean;
  onSelect(fileId: string): void;
  onSelectAll(): void;
  onSelectFiles(fileIds: string[]): void;
  onSetLocalKeep(paths: string[], keep: boolean): void;
  onOpenFile(fileId: string): void;
  onOpenGitHistory?(): void;
  gitHistoryOpening?: boolean;
  onRefresh(): void;
  refreshing: boolean;
}

export function ChangesPanel(props: Props) {
  const { locale, t } = useI18n();
  const [view, setView] = useState<'list' | 'tree'>('list');
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set());
  const [localKeepExpanded, setLocalKeepExpanded] = useState(false);

  const worktree = props.worktree;
  const summary = scopeSummary(worktree, locale);
  const pendingPush = worktree && !worktree.files.length ? pendingPushText(worktree, locale) : undefined;
  const hasChanges = !!worktree && !worktree.readError && worktree.files.length > 0;
  const normal = useMemo(() => (worktree ? normalChanges(worktree) : []), [worktree]);
  const kept = useMemo(() => (worktree ? localKeepChanges(worktree) : []), [worktree]);
  const selectedKept = useMemo(() => (worktree ? selectedLocalKeepChanges(worktree) : []), [worktree]);
  const selectedIdSet = useMemo(() => new Set(worktree?.selectedIds ?? []), [worktree?.selectedIds]);
  const normalSelectedCount = useMemo(
    () => normal.reduce((count, file) => (selectedIdSet.has(file.id) ? count + 1 : count), 0),
    [normal, selectedIdSet],
  );
  const allSelected = normal.length > 0 && normalSelectedCount === normal.length;
  const partiallySelected = normal.length > 0
    ? normalSelectedCount > 0 && normalSelectedCount < normal.length
    : selectedKept.length > 0;
  const selectAllDisabled = normal.length === 0 && selectedKept.length === 0;
  const shouldDeselectOnToggle = allSelected || (normal.length === 0 && selectedKept.length > 0);
  const keptConflictCount = useMemo(
    () => kept.reduce((count, file) => (file.status === 'U' ? count + 1 : count), 0),
    [kept],
  );
  const normalTreeKey = `${worktree?.worktreeId ?? ''}:normal`;
  const keepTreeKey = `${worktree?.worktreeId ?? ''}:keep`;
  const normalTree = useMemo(
    () => (worktree && view === 'tree' ? buildDirectoryTree(normal, t.changes.rootDirectory) : []),
    [normal, t.changes.rootDirectory, view, worktree],
  );
  const keptTree = useMemo(
    () => (worktree && view === 'tree' ? buildDirectoryTree(kept, t.changes.rootDirectory) : []),
    [kept, t.changes.rootDirectory, view, worktree],
  );
  const normalRows = useMemo(
    () => flattenChangesForRender({
      view,
      files: normal,
      tree: normalTree,
      collapsedDirs,
      keyPrefix: normalTreeKey,
    }),
    [collapsedDirs, normal, normalTree, normalTreeKey, view],
  );
  const keptRows = useMemo(
    () => flattenChangesForRender({
      view,
      files: kept,
      tree: keptTree,
      collapsedDirs,
      keyPrefix: keepTreeKey,
    }),
    [collapsedDirs, keepTreeKey, kept, keptTree, view],
  );
  const orderedNormalPaths = useMemo(
    () => (view === 'list'
      ? normal.map((file) => file.path)
      : collectVisibleTreePaths(normalTree, collapsedDirs, normalTreeKey)),
    [collapsedDirs, normal, normalTree, normalTreeKey, view],
  );
  const orderedKeptPaths = useMemo(
    () => (view === 'list'
      ? kept.map((file) => file.path)
      : collectVisibleTreePaths(keptTree, collapsedDirs, keepTreeKey)),
    [collapsedDirs, keepTreeKey, kept, keptTree, view],
  );
  const orderedVisiblePaths = useMemo(
    () => (localKeepExpanded ? [...orderedNormalPaths, ...orderedKeptPaths] : orderedNormalPaths),
    [localKeepExpanded, orderedKeptPaths, orderedNormalPaths],
  );

  const {
    panelRef,
    listRef,
    localKeepRef,
    contextMenu,
    dragState,
    activeSelectedRowSet,
    dismissContextMenu,
    consumeSuppressedClick,
    handleFileContextMenu,
    handleFilePointerDown,
    handleFileRowClick,
    handleFileRowDoubleClick,
    handleContextMenuToggleLocalKeep,
  } = useChangesPanelInteractions({
    worktree,
    localKeepExpanded,
    orderedVisiblePaths,
    onSetLocalKeep: props.onSetLocalKeep,
    onOpenFile: props.onOpenFile,
  });

  const layoutMode = props.layoutMode ?? 'idle';
  const {
    localKeepListRef,
    canResizeLocalKeep,
    effectiveLocalKeepHeight,
    resizingLocalKeep,
    handleLocalKeepResizeStart,
    handleLocalKeepResizeReset,
    handleLocalKeepResizeKeyDown,
  } = useLocalKeepResize({
    panelRef,
    localKeepExpanded,
    keptCount: kept.length,
    layoutMode,
  });

  const normalVirtualEnabled = hasChanges && normalRows.length > VIRTUALIZE_ROW_THRESHOLD;
  const keptVirtualEnabled = hasChanges && localKeepExpanded && keptRows.length > VIRTUALIZE_ROW_THRESHOLD;
  const normalScroll = useVirtualScroll(listRef, normalVirtualEnabled);
  const keptScroll = useVirtualScroll(localKeepListRef, keptVirtualEnabled);
  const normalWindow = useMemo(
    () => computeVirtualWindow(normalRows, normalScroll.scrollTop, normalScroll.viewportHeight),
    [normalRows, normalScroll.scrollTop, normalScroll.viewportHeight],
  );
  const keptWindow = useMemo(
    () => computeVirtualWindow(keptRows, keptScroll.scrollTop, keptScroll.viewportHeight),
    [keptRows, keptScroll.scrollTop, keptScroll.viewportHeight],
  );

  const activeTargetZone = dragState ? targetDropZone(dragState.fromLocalKeep) : null;

  function toggleDirectoryCollapsed(dirKey: string) {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirKey)) next.delete(dirKey);
      else next.add(dirKey);
      return next;
    });
  }

  function renderFileRow(file: Change, grouped = false, treeDepth?: number) {
    return (
      <ChangeFileRow
        key={file.id}
        file={file}
        worktree={worktree!}
        grouped={grouped}
        treeDepth={treeDepth}
        editorShort={props.editorShort}
        isRowSelected={activeSelectedRowSet.has(file.path)}
        isDraggingThis={dragState?.paths.includes(file.path) ?? false}
        onSelect={props.onSelect}
        onOpenFile={props.onOpenFile}
        onPointerDown={handleFilePointerDown}
        onContextMenu={handleFileContextMenu}
        onRowClick={handleFileRowClick}
        onRowDoubleClick={handleFileRowDoubleClick}
        consumeSuppressedClick={consumeSuppressedClick}
      />
    );
  }

  function renderDirectoryHeading(
    node: DirectoryTreeNode,
    nodeKey: string,
    depth: number,
    isCollapsed: boolean,
    isModuleHead: boolean,
    withKey = false,
  ) {
    let groupSelectedCount = 0;
    let conflictCount = 0;
    for (const file of node.allFiles) {
      if (selectedIdSet.has(file.id)) groupSelectedCount += 1;
      if (file.status === 'U') conflictCount += 1;
    }
    const groupAllSelected = node.allFiles.length > 0 && groupSelectedCount === node.allFiles.length;
    const groupIndeterminate = groupSelectedCount > 0 && groupSelectedCount < node.allFiles.length;
    const formatted = formatDirectoryLabel(node.segments);
    const guides = treeGuideOffsets(depth);
    const showCount = isModuleHead || isCollapsed;

    return (
      <div
        key={withKey ? nodeKey : undefined}
        className={`directory-heading mono ${isModuleHead ? 'is-module' : ''} ${isCollapsed ? 'is-collapsed' : ''}`}
        data-dir-path={node.fullPath}
        data-depth={depth}
        style={{ paddingLeft: `${treeIndentPx(depth)}px` }}
      >
        {guides.map((leftPx) => (
          <span key={leftPx} className="tree-guide" style={{ left: `${leftPx}px` }} aria-hidden="true" />
        ))}
        <TriStateCheckbox
          checked={groupAllSelected}
          indeterminate={groupIndeterminate}
          label={groupAllSelected ? t.changes.deselectDirectory(node.fullPath) : t.changes.selectDirectory(node.fullPath)}
          onChange={() => props.onSelectFiles(node.allFiles.map((file) => file.id))}
        />
        <Button
          className="directory-toggle min-width-zero"
          aria-expanded={!isCollapsed}
          aria-label={isCollapsed ? t.changes.expandDirectory(node.fullPath) : t.changes.collapseDirectory(node.fullPath)}
          title={node.fullPath}
          onClick={() => toggleDirectoryCollapsed(nodeKey)}
        >
          <RotatingChevron open={!isCollapsed} className="directory-chevron" />
          <Icon name="folder" className="directory-folder-icon" />
          <span className="directory-path min-width-zero">
            {formatted.prefix && (
              <>
                <span className="directory-prefix">{formatted.prefix}</span>
                <span className="directory-sep">/</span>
              </>
            )}
            <span className="directory-leaf">{formatted.leaf}</span>
          </span>
          {isCollapsed && conflictCount > 0 && (
            <span className="directory-conflict-dot" title={t.changes.localKeepConflicts(conflictCount)} aria-hidden="true" />
          )}
          {showCount && <Badge className="directory-count">{node.allFiles.length}</Badge>}
        </Button>
      </div>
    );
  }

  function renderDirectoryNodes(nodes: readonly DirectoryTreeNode[], keyPrefix: string, depth = 0) {
    return nodes.map((node) => {
      const nodeKey = `${keyPrefix}:${node.id}`;
      const isCollapsed = collapsedDirs.has(nodeKey);
      const isModuleHead = depth === 0 && node.children.length > 0;
      return (
        <div key={nodeKey} className="directory-branch">
          {renderDirectoryHeading(node, nodeKey, depth, isCollapsed, isModuleHead)}
          {!isCollapsed && (
            <>
              {node.children.length > 0 && renderDirectoryNodes(node.children, keyPrefix, depth + 1)}
              {node.files.map((file) => renderFileRow(file, true, depth + 1))}
            </>
          )}
        </div>
      );
    });
  }

  function renderVirtualRows(rows: readonly VirtualChangeRow[], startIndex: number, endIndex: number, topSpacerPx: number, bottomSpacerPx: number) {
    return (
      <>
        {topSpacerPx > 0 && <div className="virtual-spacer" style={{ height: `${topSpacerPx}px` }} aria-hidden="true" />}
        {rows.slice(startIndex, endIndex).map((row) => (
          row.kind === 'dir'
            ? renderDirectoryHeading(row.node, row.key, row.depth, row.isCollapsed, row.isModuleHead, true)
            : renderFileRow(row.file, row.grouped, row.treeDepth)
        ))}
        {bottomSpacerPx > 0 && <div className="virtual-spacer" style={{ height: `${bottomSpacerPx}px` }} aria-hidden="true" />}
      </>
    );
  }

  return (
    <section
      ref={panelRef}
      className={`changes-panel is-${layoutMode} ${props.resizingDock ? 'is-dock-resizing' : ''}`}
      data-layout-mode={layoutMode}
      style={
        layoutMode === 'peek' && props.peekHeightPx !== null && props.peekHeightPx !== undefined
          ? { flexBasis: `${props.peekHeightPx}px`, height: `${props.peekHeightPx}px` }
          : undefined
      }
      inert={layoutMode === 'hidden'}
      aria-label={t.changes.panelLabel}
      onDragStart={(event) => event.preventDefault()}
    >
      {worktree && !worktree.readError && (
        <div
          className="changes-heading"
          data-drop-zone="normal-changes"
        >
          {summary && (
            <div className="changes-summary min-width-zero">
              {hasChanges && (
                <TriStateCheckbox
                  checked={allSelected}
                  indeterminate={partiallySelected}
                  disabled={selectAllDisabled}
                  label={shouldDeselectOnToggle ? t.changes.deselectAll : t.changes.selectAll}
                  onChange={props.onSelectAll}
                />
              )}
              <span className="muted truncate">{summary}</span>
            </div>
          )}
          <div className="row">
            {hasChanges && (
              <IconButton
                icon={view === 'list' ? 'tree' : 'list'}
                label={view === 'list' ? t.changes.switchToTreeView : t.changes.switchToListView}
                onClick={() => setView(view === 'list' ? 'tree' : 'list')}
              />
            )}
            {props.onOpenGitHistory && (
              <IconButton
                icon={props.gitHistoryOpening ? 'loader' : 'gitLog'}
                label={t.gitHistory.open}
                busy={props.gitHistoryOpening}
                disabled={props.gitHistoryOpening}
                onClick={props.onOpenGitHistory}
              />
            )}
            <IconButton
              icon="refresh"
              label={t.changes.refreshChanges}
              disabled={props.refreshing}
              busy={props.refreshing}
              onClick={props.onRefresh}
            />
          </div>
        </div>
      )}
      {hasChanges && selectedKept.length > 0 && (
        <div className="change-notice local-keep-notice" role="status">
          <span className="truncate">{t.changes.localKeepSelectedNotice(selectedKept.length)}</span>
          <Button className="accent" onClick={() => props.onSelectFiles(selectedKept.map((file) => file.id))}>
            {t.changes.uncheckLocalKeepAction}
          </Button>
        </div>
      )}
      <div
        ref={listRef}
        className="changes-list scroll-area"
        data-drop-zone="normal-changes"
        onScroll={() => { if (contextMenu) dismissContextMenu(); }}
      >
        {!worktree?.readError && <SubmoduleChanges paths={worktree?.submoduleChanges} />}
        {!worktree ? (
          <Empty className="empty-state repository-empty">
            <EmptyMedia className="empty-badge"><Icon name="folder" /></EmptyMedia>
            <EmptyHeader className="empty-copy">
              <EmptyTitle className="empty-title">{t.changes.emptyRepoTitle}</EmptyTitle>
              {!props.repositoryReadsAvailable && <p className="muted help">{t.changes.browserPreviewHint}</p>}
            </EmptyHeader>
            <div className="repository-empty-actions">
              <Button
                className="primary repository-open-button"
                disabled={!!props.repositoryPicker.pending || props.repositoryPicker.locked}
                aria-busy={props.repositoryPicker.pending === 'openRepository'}
                onClick={() => props.repositoryPicker.pick('openRepository')}
              >
                {props.repositoryPicker.pending === 'openRepository' ? t.changes.openingRepo : t.changes.openLocalRepository}
              </Button>
              <Button
                className="secondary repository-create-button"
                disabled={!!props.repositoryPicker.pending || props.repositoryPicker.locked}
                aria-busy={props.repositoryPicker.pending === 'createLocalRepository'}
                onClick={() => props.repositoryPicker.pick('createLocalRepository')}
              >
                {props.repositoryPicker.pending === 'createLocalRepository' ? t.header.creatingRepository : t.header.createLocalRepository}
              </Button>
            </div>
          </Empty>
        ) : worktree.readError ? (
          <WorktreeReadState
            key={`${worktree.sessionId}:${worktree.readError.kind}`}
            issue={worktree.readError}
            repositoryPicker={props.repositoryPicker}
            repositoryReadsAvailable={props.repositoryReadsAvailable}
            refreshing={props.refreshing}
            onRefresh={props.onRefresh}
          />
        ) : !worktree.files.length ? !worktree.submoduleChanges?.length && (
          <Empty className="empty-state changes-clean-state">
            <EmptyMedia className="empty-badge success"><Icon name="check" /></EmptyMedia>
            <EmptyHeader className="empty-copy">
              <EmptyTitle className="empty-title">{t.changes.workingTreeClean}</EmptyTitle>
              {pendingPush && <span className="changes-pending-push muted small">{pendingPush}</span>}
            </EmptyHeader>
          </Empty>
        ) : (
          <div
            className={`normal-changes-zone ${activeTargetZone === 'normal-changes' ? 'drop-zone-ready' : ''} ${dragState?.overZone === 'normal-changes' ? 'drop-zone-over' : ''}`}
            data-drop-zone="normal-changes"
            data-virtualized={normalWindow.virtualized ? 'true' : undefined}
          >
            {dragState?.overZone === 'normal-changes' && (
              <div className="drop-zone-banner accent">{t.changes.dropToChangesHint}</div>
            )}
            {normal.length === 0 ? (
              <EmptyDescription className="normal-changes-empty muted help">{t.changes.noNormalChanges}</EmptyDescription>
            ) : normalWindow.virtualized ? (
              renderVirtualRows(
                normalRows,
                normalWindow.startIndex,
                normalWindow.endIndex,
                normalWindow.topSpacerPx,
                normalWindow.bottomSpacerPx,
              )
            ) : view === 'list' ? (
              normal.map((file) => renderFileRow(file))
            ) : (
              renderDirectoryNodes(normalTree, normalTreeKey)
            )}
          </div>
        )}
      </div>
      {hasChanges && (
        <Collapsible
          ref={localKeepRef}
          open={localKeepExpanded}
          onOpenChange={setLocalKeepExpanded}
          className={`local-keep-section ${activeTargetZone === 'local-keep' ? 'drop-zone-ready' : ''} ${dragState?.overZone === 'local-keep' ? 'drop-zone-over' : ''} ${resizingLocalKeep ? 'is-resizing' : ''}`}
          data-drop-zone="local-keep"
        >
          {canResizeLocalKeep && (
            <div
              role="separator"
              aria-orientation="horizontal"
              aria-label={t.changes.resizeLocalKeepLabel}
              aria-valuenow={effectiveLocalKeepHeight}
              title={t.changes.resizeLocalKeepTitle}
              tabIndex={0}
              className={`local-keep-resizer ${resizingLocalKeep ? 'is-resizing' : ''}`}
              onPointerDown={handleLocalKeepResizeStart}
              onDoubleClick={handleLocalKeepResizeReset}
              onKeyDown={handleLocalKeepResizeKeyDown}
            >
              <span className="local-keep-resizer-pill" aria-hidden="true" />
            </div>
          )}
          <CollapsibleTrigger
            className="local-keep-header"
            onClick={(event) => {
              if (consumeSuppressedClick(event)) event.preventBaseUIHandler();
            }}
          >
            <span className="local-keep-heading min-width-zero">
              <RotatingChevron open={localKeepExpanded} />
              <span className="local-keep-title truncate">{t.changes.localKeepTitle}</span>
              {keptConflictCount > 0 && (
                <Badge className="local-keep-conflict-badge danger">{t.changes.localKeepConflicts(keptConflictCount)}</Badge>
              )}
              {dragState?.overZone === 'local-keep' && (
                <span className="drop-zone-pill accent">{t.changes.dropToLocalKeepHint}</span>
              )}
            </span>
            <Badge className="dynamic-count local-keep-count">{kept.length}</Badge>
          </CollapsibleTrigger>
          <AnimatedCollapsibleContent>
            <div
              ref={localKeepListRef}
              className="local-keep-list scroll-area"
              data-virtualized={keptWindow.virtualized ? 'true' : undefined}
              style={{ maxHeight: `${effectiveLocalKeepHeight}px` }}
              onScroll={() => { if (contextMenu) dismissContextMenu(); }}
            >
              {kept.length === 0
                ? <EmptyDescription className="local-keep-empty muted help">{t.changes.localKeepEmptyHint}</EmptyDescription>
                : keptWindow.virtualized
                  ? renderVirtualRows(
                      keptRows,
                      keptWindow.startIndex,
                      keptWindow.endIndex,
                      keptWindow.topSpacerPx,
                      keptWindow.bottomSpacerPx,
                    )
                  : view === 'list'
                    ? kept.map((file) => renderFileRow(file, false))
                    : renderDirectoryNodes(keptTree, keepTreeKey)}
            </div>
          </AnimatedCollapsibleContent>
        </Collapsible>
      )}
      <ChangesPanelOverlays
        contextMenu={contextMenu}
        onDismissContextMenu={dismissContextMenu}
        dragState={dragState}
        onToggleLocalKeep={handleContextMenuToggleLocalKeep}
      />
    </section>
  );
}
