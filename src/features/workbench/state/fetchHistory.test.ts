import { describe, expect, it } from 'vitest';
import { FetchHistory } from './fetchHistory';

const repo = { id: 'orders', name: 'Orders', gitMetadataId: 'common-dir', remotes: ['origin', 'mirror'], branches: [] };
const upstream = { kind: 'fetchUpstream', upstream: 'mirror/feat/pay' } as const;
const list = { kind: 'fetchBranchList', remote: 'mirror' } as const;
const manual = { kind: 'fetchRemote', remote: 'mirror' } as const;

describe('remote fetch freshness', () => {
  it('remembers A → B → A without confusing branches, repositories or replaced Git directories', () => {
    const other = { ...repo, id: 'cli' };
    const history = new FetchHistory().withResult(repo, upstream, true, 1000).withResult(other, upstream, true, 5000);
    expect(history.shouldFetch(repo, upstream, 30_999)).toBe(false);
    expect(history.shouldFetch(repo, upstream, 31_000)).toBe(true);
    expect(history.shouldFetch(other, upstream, 31_000)).toBe(false);
    expect(history.shouldFetch({ ...repo, gitMetadataId: 'new' }, upstream, 10_000)).toBe(true);
    expect(history.shouldFetch(repo, { ...upstream, upstream: 'mirror/main' }, 10_000)).toBe(true);
    expect(history.shouldFetch(repo, list, 10_000)).toBe(true);
  });

  it.each([list, manual])('$kind covers that remote for 60s and its upstreams for 30s, never manual requests', (operation) => {
    const history = new FetchHistory().withResult(repo, operation, true, 0);
    expect(history.shouldFetch(repo, list, 59_999)).toBe(false);
    expect(history.shouldFetch(repo, list, 60_000)).toBe(true);
    expect(history.shouldFetch(repo, upstream, 29_999)).toBe(false);
    expect(history.shouldFetch(repo, upstream, 30_000)).toBe(true);
    expect(history.shouldFetch(repo, { ...upstream, upstream: 'origin/feat/pay' }, 1)).toBe(true);
    expect(history.shouldFetch(repo, { ...list, remote: 'origin' }, 1)).toBe(true);
    expect(history.shouldFetch(repo, manual, 1)).toBe(true);
  });

  it('coalesces repeated offline events without recording a success, and allows immediate manual recovery', () => {
    const offline = new FetchHistory().withResult(repo, list, false, 0);
    expect(offline.listFailed(repo)).toBe(true);
    expect(offline.shouldFetch(repo, list, 1)).toBe(false);
    expect(offline.shouldFetch(repo, list, 10_000)).toBe(true);
    expect(offline.shouldFetch(repo, upstream, 1)).toBe(true);
    expect(offline.shouldFetch(repo, manual, 1)).toBe(true);
    const recovered = offline.withResult(repo, manual, true, 2);
    expect(recovered.listFailed(repo)).toBe(false);
    expect(recovered.shouldFetch(repo, upstream, 3)).toBe(false);
  });
});
