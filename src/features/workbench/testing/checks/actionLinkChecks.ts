import { act } from 'react';
import type { OpenActionLinkRequest } from '../../../../../shared/custom-action-protocol';
import requestFixture from '../../../../../shared/fixtures/open-action-link.json';
import { disconnectedBackend } from '../../commands';
import { fixture } from '../fixtures';
import { assert, button, text, type BrowserCheckHarness } from './harness';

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

  await mount(state);
  const browserLink = document.querySelector<HTMLAnchorElement>('a.d2-link-pill');
  assert(browserLink?.href === links[0].url && browserLink.target === '_blank', 'Browser preview must retain normal external action links');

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
  await act(async () => { mr.click(); mr.click(); issue.click(); });
  assert(
    requests.length === 1 && mr.disabled && issue.disabled && mr.getAttribute('aria-busy') === 'true',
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
  checks.push('Action result links: self-hosted GitLab URL and frozen run scope, browser preview, duplicate clicks, and retry on launch failure');
}
