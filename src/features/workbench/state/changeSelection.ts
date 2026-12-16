import type { Change, Worktree } from './types';

interface FileGroups {
  normal: readonly Change[];
  kept: readonly Change[];
  byId: ReadonlyMap<string, Change>;
  conflicts: number;
  keptConflicts: number;
}

export interface SelectAllState {
  checked: boolean;
  indeterminate: boolean;
  action: 'select' | 'clear' | 'disabled';
}

interface ChangeSelection extends FileGroups {
  selectedIdSet: ReadonlySet<string>;
  selected: Change[];
  selectedKept: readonly Change[];
  unselectedIds: string[];
  hasPartial: boolean;
  selectAll: SelectAllState;
  totalSelectable: number;
}

// Reducers replace files and selectedIds instead of mutating them. Weak keys
// keep directory inputs stable across toggles without retaining old snapshots.
const snapshots = new WeakMap<readonly Change[], {
  groups: FileGroups;
  selections: WeakMap<readonly string[], ChangeSelection>;
}>();
const empty = { files: [], selectedIds: [] };

function fileSnapshot(files: readonly Change[]) {
  const cached = snapshots.get(files);
  if (cached) return cached;
  const normal: Change[] = [];
  const kept: Change[] = [];
  const byId = new Map<string, Change>();
  let conflicts = 0;
  let keptConflicts = 0;
  for (const file of files) {
    byId.set(file.id, file);
    (file.localKeep ? kept : normal).push(file);
    if (file.status === 'U') {
      conflicts += 1;
      if (file.localKeep) keptConflicts += 1;
    }
  }
  const snapshot = {
    groups: { normal, kept, byId, conflicts, keptConflicts },
    selections: new WeakMap<readonly string[], ChangeSelection>(),
  };
  snapshots.set(files, snapshot);
  return snapshot;
}

export function changeSelection(
  { files, selectedIds }: { files: readonly Change[]; selectedIds: readonly string[] } = empty,
): ChangeSelection {
  const { groups, selections } = fileSnapshot(files);
  const cached = selections.get(selectedIds);
  if (cached) return cached;
  const selectedIdSet = new Set(selectedIds);
  const selected: Change[] = [];
  const selectedKept: Change[] = [];
  const unselectedIds: string[] = [];
  let hasPartial = false;
  // Commands and scope versions use snapshot order, not checkbox click order.
  for (const file of files) {
    if (selectedIdSet.has(file.id)) {
      selected.push(file);
      if (file.localKeep) selectedKept.push(file);
      if (file.range.kind === 'partial') hasPartial = true;
    } else if (!file.localKeep) {
      unselectedIds.push(file.id);
    }
  }
  const selectedNormalCount = selected.length - selectedKept.length;
  const normalCount = groups.normal.length;
  const totalSelectable = normalCount + selectedKept.length;
  const checked = normalCount > 0 && selectedNormalCount === normalCount;
  // With only kept files, the checkbox can clear an explicit selection but cannot select more.
  const onlyKeptSelected = normalCount === 0 && selectedKept.length > 0;
  const result: ChangeSelection = {
    ...groups, selectedIdSet, selected, selectedKept, unselectedIds, hasPartial, totalSelectable,
    selectAll: {
      checked,
      indeterminate: onlyKeptSelected || (selectedNormalCount > 0 && !checked),
      action: checked || onlyKeptSelected ? 'clear' : normalCount > 0 ? 'select' : 'disabled',
    },
  };
  selections.set(selectedIds, result);
  return result;
}

export function normalChanges(worktree: Pick<Worktree, 'files'>): readonly Change[] {
  return fileSnapshot(worktree.files).groups.normal;
}

export function localKeepChanges(worktree: Pick<Worktree, 'files'>): readonly Change[] {
  return fileSnapshot(worktree.files).groups.kept;
}

export function selectedLocalKeepChanges(worktree: Pick<Worktree, 'files' | 'selectedIds'>): readonly Change[] {
  return changeSelection(worktree).selectedKept;
}

export function selectedFiles(worktree: Worktree): Change[] {
  return changeSelection(worktree).selected;
}

export function computeNormalUnselectedIds(files: readonly Change[], selectedIds: readonly string[]): string[] {
  return changeSelection({ files, selectedIds }).unselectedIds;
}
