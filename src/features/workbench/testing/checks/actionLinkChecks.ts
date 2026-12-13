import { act } from 'react';
import type { OpenActionLinkRequest } from '../../../../../shared/custom-action-protocol';
import requestFixture from '../../../../../shared/fixtures/open-action-link.json';
import { disconnectedBackend } from '../backend';
import { fixture } from '../fixtures';
import { assert, button, createControlledWindow, text, type BrowserCheckHarness } from './harness';

export async function runActionLinkChecks({ mount, checks }: BrowserCheckHarness) {
  const state = fixture('rich-card');
  const tree = state.worktrees[0];
  const run = tree.activeRun!;
  const links = [
    { label: 'MR !17', url: requestFixture.url },
    { label: 'Issue #42', url: 'https://github.com/acme/orders/issues/42' },
  ];
  run.runId = requestFixture.runId;
  run.frozenTarget = requestFixture.target;
  run.links = links;
  tree.messages[0].links = links;
  tree.messages[0].card!.blocks!.unshift({
    type: 'markdown',
    content: `[View the diff](${links[0].url}) and ${links[1].url}. [Other](https://unlisted.test/) [Private](https://user:pass@example.test/) [Invalid](https://%) [File](file:///tmp/test)`,
  });

  await mount(state);
  const browserLink = document.querySelector<HTMLAnchorElement>('a.d2-link-pill');
  assert(browserLink?.href === links[0].url && browserLink.target === '_blank', 'Browser preview must retain normal external action links');
  const inlinePreview = [...document.querySelectorAll<HTMLAnchorElement>('a.d2-md-link')];
  assert(inlinePreview.length === 3 && inlinePreview[0].href === links[0].url && inlinePreview[1].href === links[1].url
    && inlinePreview.every((link) => link.target === '_blank' && link.relList.contains('noopener') && link.relList.contains('noreferrer')),
  'Markdown preview accepts HTTP(S) only, without credentials, opener access, or trailing punctuation');

  await mount(state, disconnectedBackend, createControlledWindow().controller);
  assert(!document.querySelector('.d2-sheet a, .d2-md-link, .d2-link-pill') && text().includes(links[0].url),
    'A desktop without the run-scoped opener must show text rather than falling back to WebView navigation');
  const requests: OpenActionLinkRequest[] = [];
  let rejectOpen: (error: Error) => void = () => {};
  await mount(state, {
    ...disconnectedBackend,
    openActionLink(request: OpenActionLinkRequest) {
      requests.push(request);
      return requests.length === 1 ? new Promise<void>((_, reject) => { rejectOpen = reject; }) : Promise.resolve();
    },
  });
  const mr = button('MR !17');
  const issue = button('Issue #42');
  const inline = button('View the diff');
  assert(!document.querySelector('.d2-md a') && document.querySelectorAll('button.d2-md-link').length === 2
    && document.querySelector('.d2-md')?.textContent?.includes('Other'), 'Only exact published Markdown URLs are actionable on desktop');
  await act(async () => { mr.click(); mr.click(); issue.click(); inline.click(); });
  assert(
    requests.length === 1 && mr.disabled && issue.disabled && inline.disabled && mr.getAttribute('aria-busy') === 'true',
    'A desktop link must open through the backend once and show feedback until the browser launch returns',
  );
  assert(
    JSON.stringify(requests[0]) === JSON.stringify(requestFixture),
    'GitLab link click must preserve the self-hosted URL and the originating run and frozen worktree',
  );

  await act(async () => { rejectOpen(new Error('Browser could not open the link')); });
  assert(!mr.disabled && !issue.disabled && text().includes('Browser could not open the link'), 'A failed browser launch must show an error and allow retry');
  await act(async () => { mr.click(); });
  assert(requests.at(1)?.url === links[0].url && !mr.disabled, 'A desktop link is available again after a successful retry');
  await act(async () => { inline.click(); inline.click(); });
  assert(JSON.stringify(requests.slice(2)) === JSON.stringify([requestFixture]) && !inline.disabled,
    'Inline links must reuse the guarded desktop opener with the same run, URL, and frozen checkout');
  checks.push('Action result links: self-hosted GitLab URL and frozen run scope, browser preview, duplicate clicks, and retry on launch failure');
}
