import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import fixture from '../../../shared/fixtures/git-history.json';
import { decodeGitHistoryPage } from '../../../shared/git-history-protocol';
import { GitHistoryCommitList } from './GitHistoryCommitList';

it('keeps dense graph lanes distinct instead of compressing them into a fixed-width gutter', () => {
  const page = decodeGitHistoryPage(fixture.page);
  const commits = Array.from({ length: 16 }, (_, index) => ({
    ...page.commits[0], oid: `branch-${index}`, parents: [`root-${index}`],
  }));
  const html = renderToStaticMarkup(createElement(GitHistoryCommitList, {
    page: { ...page, commits }, query: '', resultKey: 'dense', listRef: { current: null }, selected: commits[0],
    animated: false, reading: false, error: undefined, onLoadMore() {}, onChoose() {},
  }));
  const centers = [...html.matchAll(/<circle [^>]*cx="([\d.]+)"/g)].map(([, x]) => Number(x));
  expect(centers).toHaveLength(commits.length);
  for (let lane = 1; lane < centers.length; lane++) {
    expect(centers[lane] - centers[lane - 1]).toBeGreaterThanOrEqual(10);
  }
});
