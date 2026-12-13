import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { getMessages } from '../../../i18n';
import { sampleWorktree } from '../testing/fixtures';
import { ChangesPanel } from './ChangesPanel';
import { CompactFilesDrawer } from './CompactFilesDrawer';
import {
  ROW_HEIGHT_COMPACT_FILE_PX,
  VIRTUALIZE_OVERSCAN_ROWS,
  VIRTUALIZE_ROW_THRESHOLD,
  compactFileIndices,
} from './changesPanelVirtual';

function checkbox(html: string, path: string) {
  return html.match(/<[^>]*role="checkbox"[^>]*>/g)?.find((tag) => tag.includes(`aria-label="Select ${path}"`));
}

describe('Compact Files Drawer', () => {
  it('keeps native keyboard entry and focused neighbors mounted without rendering intervening rows', () => {
    const count = 10_000;
    const height = ROW_HEIGHT_COMPACT_FILE_PX;
    expect(height).toBe(26);
    expect(compactFileIndices(0, 0, 0, -1)).toEqual([]);
    expect(compactFileIndices(VIRTUALIZE_ROW_THRESHOLD, 0, 184, -1)).toHaveLength(VIRTUALIZE_ROW_THRESHOLD);
    for (const top of [-70, 0, height * 5_000, height * count]) {
      const indices = compactFileIndices(count, top, height * 7, 42);
      expect(indices).toEqual([...new Set(indices)].sort((a, b) => a - b));
      expect(indices).toEqual(expect.arrayContaining([0, 41, 42, 43, count - 1]));
      expect(indices.length).toBeLessThanOrEqual(7 + 2 * VIRTUALIZE_OVERSCAN_ROWS + 5);
      const start = Math.max(0, Math.min(top / height, count - 7));
      for (let i = start; i < start + 7; i += 1) expect(indices).toContain(i);
    }
  });

  it('announces Git status and preserves conflict and partial-staging cues in both groups', () => {
    const { changes } = getMessages('en');
    const worktree = sampleWorktree();
    const [partial, conflict] = worktree.files;
    worktree.files = [partial, { ...conflict, status: 'U' },
      { ...partial, id: 'kept-partial', path: 'kept.ts', localKeep: true },
      { ...conflict, id: 'kept-conflict', path: 'conflict.ts', localKeep: true, status: 'U' }];
    const render = (localKeepOpen: boolean) => renderToStaticMarkup(createElement(CompactFilesDrawer, {
      id: 'files', worktree, localKeepOpen, onToggleLocalKeep() {}, onSelect() {},
    }));
    const collapsed = render(false);
    expect(collapsed).toContain('local-keep-conflict-badge danger');
    expect(collapsed).toContain(changes.localKeepConflicts(1));
    const expanded = render(true);
    expect(expanded).toContain('compact-file-row compact-keep-row conflicted');
    expect(expanded.match(/class="file-badge warning"/g)).toHaveLength(2);
    expect(expanded.match(/class="file-badge danger"/g)).toHaveLength(2);
    expect(expanded.split(changes.conflictBadge)).toHaveLength(3);
    const description = checkbox(expanded, 'conflict.ts')?.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(description).toBeTruthy();
    expect(expanded).toContain(`id="${description}" class="git-status git-U" role="img" aria-label="${changes.gitStatus('U')}">!</span>`);
  });

  it('windows normal and kept groups independently, retaining the shared checkbox scope and badges', () => {
    const worktree = sampleWorktree();
    const count = 500;
    worktree.files = Array.from({ length: count * 2 }, (_, i) => ({
      ...worktree.files[i === 0 ? 0 : 1], id: `id${i}`, path: `dir/${i}.ts`, localKeep: i >= count, submodule: i === 1,
    }));
    worktree.submoduleChanges = ['vendor/changed'];
    worktree.selectedIds = ['id0', `id${count}`];
    const html = renderToStaticMarkup(createElement(CompactFilesDrawer, {
      id: 'files', worktree, localKeepOpen: true, onToggleLocalKeep() {}, onSelect() {},
    }));
    expect(html.match(/data-virtualized="true"/g)).toHaveLength(2);
    expect(html.match(/data-file-path=/g)!.length).toBeLessThan(100);
    expect(html).toContain('compact-keep-row');
    expect(html).toContain('submodule-changes');
    expect(html).toContain('Submodule');
    expect(html).toContain('Partial staged');
    expect(checkbox(html, 'dir/0.ts')).toContain('aria-checked="true"');
    expect(checkbox(html, 'dir/1.ts')).toContain('aria-checked="false"');
    expect(checkbox(html, 'dir/500.ts')).toContain('aria-checked="true"');
    const heights = Array.from(html.matchAll(/style="height:(\d+)px"/g), (match) => Number(match[1]));
    expect(heights.reduce((sum, height) => sum + height, 0)).toBe(worktree.files.length * ROW_HEIGHT_COMPACT_FILE_PX);

    const full = renderToStaticMarkup(createElement(ChangesPanel, {
      worktree, editorShort: 'IDE', repositoryPicker: { pending: undefined, pick() {} }, repositoryReadsAvailable: true,
      onSelect() {}, onSelectAll() {}, onSelectFiles() {}, onOpenFile() {}, onSetLocalKeep() {}, onRefresh() {}, refreshing: false,
    }));
    expect(checkbox(full, 'dir/0.ts')).toContain('aria-checked="true"');
    expect(checkbox(full, 'dir/1.ts')).toContain('aria-checked="false"');
    expect(full).toContain('height:40px');
    expect(full).not.toContain('data-selected="true"');
  });
});
