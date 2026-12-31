import type { CleanupPreview, CleanupSelection } from '../../../../../shared/generated';
import { getMessages } from '../../../../i18n/messages';
import { disconnectedBackend } from '../backend';
import { fixture } from '../fixtures';
import { assert, button, click, clickElement, type BrowserCheckHarness } from './harness';

export async function runLocalCleanupChecks({ mount, checks }: BrowserCheckHarness) {
  const copy = getMessages('en').settings.cleanup;
  const state = fixture('rich-card');
  const run = state.worktrees[0].activeRun!;
  const requests: CleanupSelection[] = [];
  const temporary = { count: 2, revision: 'a'.repeat(64) };
  const history = { count: 1, revision: 'b'.repeat(64) };
  let preview: CleanupPreview = {
    temporary: { group: temporary, bytes: 1024 ** 2 },
    history: { group: history, bytes: 512 * 1024 },
  };
  await mount(state, {
    ...disconnectedBackend,
    cleanup: {
      async preview() { return preview; },
      async clean(request) {
        requests.push(request);
        if (request.history) return { temporaryRemoved: 0, removedRunIds: [run.runId], skipped: 0, failed: false };
        return { temporaryRemoved: 1, removedRunIds: [], skipped: 1, failed: false };
      },
    },
  });
  const pick = (kind: string) => clickElement(document.querySelector<HTMLElement>(`[data-cleanup-kind="${kind}"]`)!);
  const result = () => document.querySelector('[data-cache-cleanup] [role="status"]')?.textContent;
  const title = state.worktrees[0].messages[0].title;
  assert(document.body.textContent?.includes(title), 'Completed task must be visible before clearing history');
  await click('Settings');
  const viewport = document.querySelector<HTMLElement>('.settings-content')!;
  const updateRow = viewport.querySelector('.settings-update-row')!.getBoundingClientRect();
  const dividers = [...viewport.children].filter((group) => {
    const style = getComputedStyle(group);
    return style.borderTopWidth !== '0px' || style.borderBottomWidth !== '0px';
  });
  assert(dividers.length === 2 && dividers.every((group) => {
    const { left, right } = group.getBoundingClientRect();
    return left === updateRow.left && right === updateRow.right;
  }), 'General settings dividers must align with the content edges');
  const language = viewport.querySelector('[data-setting-group="app-language"]')!.getBoundingClientRect();
  const theme = viewport.querySelector('[data-setting-group="app-theme"]')!.getBoundingClientRect();
  const update = button('Check for Updates').getBoundingClientRect();
  const cleanup = button(copy.scan).getBoundingClientRect();
  assert(language.left === theme.left && update.left === cleanup.left && cleanup.top - update.top === theme.top - language.top,
    'General settings should align related controls and use consistent row spacing');

  viewport.style.maxHeight = '175px';
  const visible = (el: Element) => {
    const area = viewport.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    return rect.top >= area.top - 1 && rect.bottom <= area.bottom + 1;
  };
  viewport.scrollTop = viewport.scrollHeight;
  const before = viewport.scrollTop;
  await click(copy.scan);
  assert(viewport.scrollTop > before && visible(document.querySelector('.cleanup-list')!) && visible(button(copy.review)),
    'Review items must reveal both cleanup options and the action in a short viewport');
  assert(button(copy.review).disabled, 'Cleanup must not preselect any category');
  const counts = [...document.querySelectorAll<HTMLElement>('.cleanup-row [data-slot="badge"]')];
  assert(counts.length === 2 && counts[0].getBoundingClientRect().right === counts[1].getBoundingClientRect().right,
    'Both cleanup counts must align at the right edge');
  const details = [...document.querySelectorAll('.cleanup-details')];
  assert(details[0].textContent?.includes('1 MB') && details[1].textContent?.includes('512 KB'),
    'Each category shows its own file size alongside the count');
  assert(!viewport.textContent?.includes('src-tauri/target') && viewport.scrollWidth <= viewport.clientWidth,
    'Cleanup must fit the settings panel and only show app data');
  const footer = () => document.querySelector('.cleanup-footer')?.textContent;
  await pick('temporary');
  assert(footer()?.includes(copy.estimate('1 MB')), 'Only the checked category contributes to the estimate');
  await clickElement(counts[1]);
  assert(footer()?.includes(copy.selected(3)) && footer()?.includes(copy.estimate('1.5 MB')),
    'Clicking anywhere on a row must update the selected count and size');
  await click(copy.review);
  assert(visible(button(copy.deleteBoth)) && document.querySelector('.local-cleanup-confirm')?.textContent?.includes(copy.confirm(2, 1)),
    'Both categories must be named and counted when selected together');
  await click('Cancel');
  await pick('history');
  await click(copy.review);
  await click(copy.clear);
  assert(requests[0]?.history === null && requests[0].temporary === temporary && !('builds' in requests[0]),
    'Temporary-only cleanup must omit history, byte estimates and build directories');
  assert(result()?.includes(copy.result(1, 0, 1)) && visible(document.querySelector('[data-cache-cleanup] [role="status"]')!),
    'The summary must be visible and distinguish removed and skipped items');
  await pick('history');
  await click(copy.review);
  assert(document.querySelector('.local-cleanup-confirm')?.textContent?.includes(copy.confirm(0, 1)), 'Confirm permanent deletion separately');
  await click('Cancel');
  assert(requests.length === 1, 'Cancelling history cleanup must not run it');
  await click(copy.review);
  await click(copy.deleteHistory);
  assert(requests[1]?.temporary === null && requests[1]?.history === history, 'Only explicitly confirmed history may be deleted');
  assert(result()?.includes(copy.result(0, 1, 0)), 'Show confirmed history count');
  preview = { ...preview, temporary: { group: temporary, bytes: null } };
  await click(copy.refresh);
  assert(button(copy.review).disabled, 'Refreshing the preview must clear the selection');
  await pick('temporary');
  await pick('history');
  assert(footer()?.includes(copy.unavailable) && !footer()?.includes('512 KB') && !button(copy.review).disabled,
    'An unknown size must not become a partial total or block cleanup');
  await click('Close Settings');
  assert(!document.body.textContent?.includes(title), 'Cleared message should not return after closing Settings');
  checks.push('General: layout, cleanup estimates, automatic scrolling, cancellation, history confirmation and partial results');
}
