import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sampleWorktree } from '../testing/fixtures';
import { repositorySnapshot } from '../testing/repository-fixture';
import { mergeSnapshot, readScopeVersion, serializeWorkbenchPersistence } from './repositories';
import {
  changeSelection, compactStatusSummary, emptyWorkbench, primaryAction, scopeSummary, selectedFiles, workbenchReducer,
} from './workbench';

describe('worktree file selection', () => {
  it('shares file-order projections across renders and invalidates only the affected inputs', () => {
    const tree = sampleWorktree();
    tree.files[3] = { ...tree.files[3], localKeep: true, status: 'U' };
    tree.selectedIds = ['release', 'missing', 'pay', 'order', 'order'];
    const before = changeSelection(tree);
    expect(before.selected.map((file) => file.id)).toEqual(['order', 'pay', 'release']);
    expect(before.selectedKept).toEqual([tree.files[3]]);
    expect(before.unselectedIds).toEqual(['retry', 'lock']);
    expect(before).toMatchObject({
      selectAll: { checked: false, indeterminate: true, action: 'select' }, hasPartial: true,
      totalSelectable: 5, conflicts: 1, keptConflicts: 1,
    });
    const edited = { ...tree, prompt: { revision: 1, text: 'still typing' } };
    expect(changeSelection(edited)).toBe(before);
    expect(selectedFiles(edited)).toBe(before.selected);
    const unchecked = changeSelection({ ...tree, selectedIds: ['pay'] });
    expect(unchecked.normal).toBe(before.normal);
    expect(unchecked.kept).toBe(before.kept);
    expect(unchecked.selected).toEqual([tree.files[1]]);
    expect(unchecked.totalSelectable).toBe(4);
    expect(unchecked.hasPartial).toBe(false);
    const updated = { ...tree, files: tree.files.map((file) => ({ ...file, localKeep: false, commitToken: 'fresh' })) };
    expect(changeSelection(updated).kept).toEqual([]);
    expect(selectedFiles(updated)[0]).toBe(updated.files[0]);
    expect(selectedFiles(updated)[0].commitToken).toBe('fresh');
  });

  it.each([
    { normal: false, selected: [], checked: false, indeterminate: false, action: 'disabled', next: [] },
    { normal: false, selected: ['pay'], checked: false, indeterminate: true, action: 'clear', next: [] },
    { normal: true, selected: ['pay'], checked: false, indeterminate: false, action: 'select', next: ['pay', 'order'] },
    { normal: true, selected: ['order'], checked: true, indeterminate: false, action: 'clear', next: [] },
  ])('keeps Select All state and behavior aligned with Local Keep: $action, normal=$normal', ({ normal, selected, checked, indeterminate, action, next }) => {
    const tree = sampleWorktree();
    const [order, pay] = tree.files;
    tree.files = [...(normal ? [order] : []), { ...pay, localKeep: true }];
    tree.selectedIds = selected;
    const state = { ...emptyWorkbench(), worktrees: [tree] };
    expect(changeSelection(tree).selectAll).toEqual({ checked, indeterminate, action });
    const toggled = workbenchReducer(state, { type: 'selectAll', worktreeId: tree.worktreeId });
    expect(toggled.worktrees[0].selectedIds).toEqual(next);
  });

  it('bounds ID reads for large scopes, summaries and bulk toggles without timing assumptions', () => {
    const tree = sampleWorktree();
    tree.statusVersion = 'live';
    tree.files = Array.from({ length: 1_000 }, (_, i) => ({ ...tree.files[1], id: `id${i}`, path: `src/${i}.ts` }));
    let reads = 0;
    tree.selectedIds = new Proxy(tree.files.slice(1).map((file) => file.id), {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
        return Reflect.get(target, key, receiver);
      },
    });
    tree.scopeVersion = readScopeVersion(tree);
    expect(tree.scopeVersion).toMatch(/^scope1:[a-f0-9]{64}$/);
    const state = { ...emptyWorkbench(), worktrees: [tree] };
    const { worktreeId } = tree;
    expect(scopeSummary(tree)).toContain('999/1000');
    expect(compactStatusSummary(tree, true).tone).toBe('ready');
    expect(primaryAction(tree, true).disabled).toBe(false);
    const all = workbenchReducer(state, { type: 'selectAll', worktreeId }).worktrees[0];
    const fileIds = ['invalid', 'id0', 'id0', ...tree.files.map((file) => file.id)];
    const bulk = workbenchReducer(state, { type: 'selectFiles', worktreeId, fileIds });
    expect(reads).toBeLessThan(5 * tree.files.length);
    expect(all.selectedIds.at(-1)).toBe('id0');
    expect(bulk.worktrees[0].selectedIds).toEqual(all.selectedIds);
    expect(bulk.worktrees[0].scopeVersion).toBe(all.scopeVersion);
    expect(workbenchReducer(bulk, { type: 'selectFiles', worktreeId, fileIds }).worktrees[0].selectedIds).toEqual([]);
  });

  it('keeps the exact ordered scope encoding, including unchecked kept IDs but not write tokens', () => {
    const tree = sampleWorktree();
    tree.statusVersion = 'live';
    tree.head = null;
    tree.files[0] = { ...tree.files[0], contentVersion: 'content', commitToken: 'secret' };
    tree.files[1] = { ...tree.files[1], localKeep: true, contentVersion: 'kept' };
    tree.files[3] = { ...tree.files[3], localKeep: true };
    tree.selectedIds = ['retry', 'pay', 'order'];
    const expected = JSON.stringify([null, 'feat/pay', [
      ['order', 'content', 'partial'], ['pay', 'kept', 'unstaged', 'localKeep'], ['retry', null, 'unstaged'],
    ], ['pay', 'release']]);
    const key = 'scope1:' + createHash('sha256').update(expected).digest('hex');
    expect(readScopeVersion(tree)).toBe(key);
    expect(readScopeVersion({ ...tree, selectedIds: tree.selectedIds.toReversed() })).toBe(key);
    expect(readScopeVersion({ ...tree, files: tree.files.toReversed() })).not.toBe(key);
    expect(readScopeVersion({ ...tree, files: tree.files.filter((file) => file.id !== 'release') })).not.toBe(key);
    expect(readScopeVersion({ ...tree, statusVersion: undefined })).toBe(tree.scopeVersion);
  });

  it.each([true, false])('restores a checked submodule only with the same scope (legacy selection: %s)', (legacy) => {
    const snapshot = repositorySnapshot();
    const tree = snapshot.worktrees[0];
    tree.files[1] = { ...tree.files[1], submodule: true };
    const initial = mergeSnapshot(emptyWorkbench(), snapshot, true);
    expect(initial.worktrees[0].selectedIds).not.toContain('pay');
    const checked = workbenchReducer(initial, { type: 'select', worktreeId: tree.worktreeId, fileId: 'pay' });
    const draft = serializeWorkbenchPersistence(checked, 0).worktrees[0];
    const version = draft.scopeVersion;
    if (legacy) {
      draft.scopeVersion = JSON.stringify([tree.head, tree.branch, tree.files.map((file) => [file.id, file.contentVersion, file.range.kind])]);
      delete draft.unselectedIds;
      draft.selectedIds.push('removed');
    }
    const restore = (live: typeof snapshot) =>
      mergeSnapshot(emptyWorkbench(), live, true, new Map([[tree.worktreeId, draft]])).worktrees[0];
    const restored = restore(snapshot);
    expect(restored.selectedIds).toContain('pay');
    expect(restored.selectedIds).not.toContain('removed');
    expect(restored.scopeVersion).toBe(version);
    const changed = structuredClone(snapshot);
    changed.worktrees[0].files[1].contentVersion = 'new-pointer';
    const stale = restore(changed);
    expect(stale.selectedIds).not.toContain('pay');
    expect(stale.selectedIds).toContain('order');
    expect(stale.scopeVersion).toBe(readScopeVersion(stale));
  });
});
