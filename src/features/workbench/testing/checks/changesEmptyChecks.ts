import { getMessages } from '../../../../i18n/messages';
import { disconnectedBackend } from '../backend';
import { fixture } from '../fixtures';
import { assert, button, checkboxState, click, clickElement, createControlledWindow, type BrowserCheckHarness } from './harness';

export async function runChangesEmptyChecks({ checks, mount, zh }: BrowserCheckHarness) {
  const en = getMessages('en');
  const emptyState = () => document.querySelector<HTMLElement>('[data-changes-empty]');
  const keepHeader = () => document.querySelector<HTMLButtonElement>('.local-keep-header')!;
  const pendingCommits = { kind: 'tracked', branch: 'upstream/feat/pay', ahead: 2, behind: 0, localOnly: true } as const;
  await mount(fixture('empty'));
  assert(!document.querySelector('.repository-empty-actions .repository-clone-button'),
    'Without a clone backend the empty state must not offer an unavailable action');

  const clean = fixture('clean');
  clean.worktrees[0].remote = pendingCommits;
  await mount(clean);
  const cleanHeading = document.querySelector<HTMLElement>('.changes-heading');
  const refresh = cleanHeading?.querySelector<HTMLButtonElement>('[aria-label="Refresh Changes"]');
  assert(cleanHeading && refresh
    && !cleanHeading.querySelector('.changes-summary, [role="checkbox"], [aria-label="Switch to directory tree view"]')
    && emptyState()?.dataset.changesEmpty === 'clean'
    && emptyState()?.querySelector('.empty-badge.success')
    && emptyState()?.querySelector('.empty-title')?.textContent === en.changes.workingTreeClean,
  'A clean worktree should show one clean status and keep the toolbar without selection controls');
  const toolbarRight = cleanHeading.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(cleanHeading).paddingRight);
  assert(Math.abs(refresh.getBoundingClientRect().right - toolbarRight) < 1, 'Refresh should stay right-aligned without the scope summary');
  assert(emptyState()?.querySelector('.changes-pending-push')?.textContent === en.header.basedOnLocalRecords(en.header.commitsToPush(2)) && button('C-Push').disabled,
    'A clean worktree must distinguish pending pushes from file changes without enabling C-Push');

  const keptOnly = { ...fixture('local-keep-only'), locale: 'zh' as const, theme: 'dark' as const, liquidGlass: true };
  keptOnly.worktrees[0].remote = pendingCommits;
  await mount(keptOnly, { ...disconnectedBackend, async openGitHistoryWindow() {} });
  const state = emptyState();
  const badge = state?.querySelector('.empty-badge.accent');
  const title = state?.querySelector('.empty-title');
  const zone = state?.closest('.normal-changes-zone[data-drop-zone="normal-changes"]');
  assert(state?.dataset.changesEmpty === 'local-keep-only' && badge && title && zone
    && title.textContent === zh.changes.noNormalChanges && !state.querySelector('.empty-badge.success')
    && state.querySelector('.changes-pending-push')?.textContent === zh.header.basedOnLocalRecords(zh.header.commitsToPush(2)),
  'Only Local Keep should use the same empty state with a distinct badge and truthful copy');
  const badgeBounds = badge.getBoundingClientRect();
  const titleBounds = title.getBoundingClientRect();
  const zoneBounds = zone.getBoundingClientRect();
  assert(badgeBounds.bottom < titleBounds.top
    && Math.abs(badgeBounds.left + badgeBounds.width / 2 - (zoneBounds.left + zoneBounds.width / 2)) < 1
    && Math.abs((badgeBounds.top + titleBounds.bottom) / 2 - (zoneBounds.top + zoneBounds.bottom) / 2) <= 8
    && zoneBounds.bottom <= keepHeader().getBoundingClientRect().top,
  'The badge and title must center in the changes area above the Local Keep group');
  assert(!document.querySelector('.changes-summary') && button(zh.changes.refreshChanges) && button(zh.gitHistory.open)
    && button(zh.changes.switchToTreeView) && keepHeader().getAttribute('aria-expanded') === 'false'
    && document.querySelector('.local-keep-count')?.textContent === '1',
  'Only Local Keep should hide the inactive selection summary, not the toolbar or the Local Keep group');

  await clickElement(keepHeader());
  const keptCheckbox = document.querySelector<HTMLElement>('.local-keep-list [role="checkbox"]');
  assert(keptCheckbox && checkboxState(keptCheckbox) === 'false', 'The kept file must be accessible and unchecked');
  await clickElement(keptCheckbox);
  assert(checkboxState(keptCheckbox) === 'true' && emptyState() === state && document.querySelector('.local-keep-notice')
    && checkboxState(document.querySelector('.changes-summary [role="checkbox"]')) === 'mixed',
  'Checking a kept file must restore selection controls without replacing the empty status');
  await click(zh.changes.uncheckLocalKeepAction);
  assert(checkboxState(keptCheckbox) === 'false' && !document.querySelector('.changes-summary, .local-keep-notice'),
    'Clearing the only selection should remove the selection controls again');

  const withSubmoduleChanges = fixture('local-keep-only');
  const longPath = `vendor/${'nested/'.repeat(20)}changed`;
  withSubmoduleChanges.worktrees[0].submoduleChanges = [longPath];
  await mount(withSubmoduleChanges);
  assert(document.querySelector('.submodule-changes') && !emptyState(),
    'Read-only submodule changes outside Local Keep must not be presented as an empty changes area');
  await clickElement(document.querySelector<HTMLButtonElement>('.submodule-changes-toggle')!);
  const truncated = document.querySelector<HTMLElement>('.submodule-changes li > .truncate');
  assert(truncated && truncated.scrollWidth > truncated.clientWidth && getComputedStyle(truncated).textOverflow === 'ellipsis'
    && truncated.parentElement?.title === longPath && getComputedStyle(truncated.parentElement).display === 'list-item',
  'Long submodule paths should truncate inside the list item, preserving its marker and full title');

  const compact = { ...fixture('local-keep-only'), windowPrefs: fixture('compact').windowPrefs, theme: 'light' as const };
  await mount(compact, disconnectedBackend, createControlledWindow().controller);
  await clickElement(document.querySelector<HTMLButtonElement>('.compact-files-trigger')!);
  const drawer = document.querySelector('.compact-files-drawer');
  const compactState = emptyState();
  assert(drawer && compactState && drawer.contains(compactState) && compactState.querySelector('.empty-badge.accent')
    && compactState.querySelector('.empty-title')?.textContent === en.changes.noNormalChanges
    && getComputedStyle(compactState).flexDirection === 'row',
  'Compact Mode should use a smaller presentation of the same Local Keep status');
  await clickElement(drawer.querySelector<HTMLButtonElement>('.compact-keep-toggle')!);
  const compactKept = drawer.querySelector<HTMLElement>('.compact-keep-row [role="checkbox"]');
  assert(compactKept, 'The compact empty state must leave the kept file accessible');
  await clickElement(compactKept);
  const compactAll = document.querySelector<HTMLElement>('.compact-selection-group > [role="checkbox"]')!;
  assert(checkboxState(compactAll) === 'mixed' && compactAll.getAttribute('aria-label') === en.changes.deselectAll
    && document.querySelector('.compact-files-trigger .compact-kept-selection')?.getAttribute('aria-label') === en.changes.localKeepSelectedNotice(1),
  'An explicitly checked kept file must be visible in the compact summary and enable clearing the mixed selection');
  await clickElement(compactAll);
  assert(checkboxState(compactKept) === 'false' && checkboxState(compactAll) === 'false'
    && !document.querySelector('.compact-kept-selection'), 'Clearing the only selected kept file must clear the compact indicator');
  checks.push('Git empty states: centered clean and Local Keep statuses, distinct badges, pending pushes, working controls, and a compact layout');
}
