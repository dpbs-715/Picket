import { describe, expect, it } from 'vitest';
import { fixture } from '../testing/fixtures';
import { describeRemoteStatus, pendingPushText } from './remoteStatus';
import { compactStatusSummary } from './selectors';
import type { Worktree } from './types';

function cleanWorktree(remote: Worktree['remote']): Worktree {
  return { ...fixture('clean').worktrees[0], remote };
}

const tracked = { kind: 'tracked', branch: 'origin/main', ahead: 0, behind: 0, localOnly: true } as const;

describe('Remote sync display', () => {
  it('does not claim a live sync when the local counts are zero', () => {
    const worktree = cleanWorktree(tracked);
    expect(describeRemoteStatus(worktree, 'en').summary).toBe('No known commit differences · Based on local records');
    expect(pendingPushText(worktree, 'en')).toBeUndefined();
    expect(compactStatusSummary(worktree, true).label).toBe('No uncommitted changes');
  });

  it('distinguishes pending local commits from uncommitted changes', () => {
    const worktree = cleanWorktree({ ...tracked, ahead: 2 });
    expect(compactStatusSummary(worktree, true).label).toBe('2 commits to push · Based on local records');
    expect(pendingPushText(worktree, 'zh')).toBe('2 \u4e2a\u63d0\u4ea4\u5f85\u63a8\u9001 · \u6309\u672c\u673a\u8bb0\u5f55');
  });

  it('describes remote-only commits without showing a push count', () => {
    const worktree = cleanWorktree({ ...tracked, behind: 1, localOnly: false });
    expect(describeRemoteStatus(worktree, 'en').summary).toBe('1 remote commit to pull');
    expect(pendingPushText(worktree, 'en')).toBeUndefined();
  });

  it('distinguishes an unset target from unknown counts and does not show stale counts after a read failure', () => {
    const missing = cleanWorktree({ kind: 'missing', reason: 'No remote configured' });
    const unavailable = cleanWorktree({ kind: 'error', reason: 'No local record' });
    const failedRead: Worktree = { ...cleanWorktree({ ...tracked, ahead: 2 }), readError: { kind: 'readFailed', detail: 'Git index locked' } };
    expect(describeRemoteStatus(missing, 'en')).toMatchObject({ shortLabel: 'No target', reason: 'No remote configured' });
    expect(describeRemoteStatus(unavailable, 'en')).toMatchObject({ shortLabel: 'Unknown', reason: 'No local record' });
    expect(describeRemoteStatus(failedRead, 'en')).toEqual({ shortLabel: 'Unknown', summary: 'Cannot confirm sync status' });
    expect(pendingPushText(failedRead, 'en')).toBeUndefined();
  });
});
