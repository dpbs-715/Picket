import { describe, expect, it, vi } from 'vitest';
import type { WorkbenchSaveRequest } from '../../../../shared/workbench-persistence-protocol';
import { WorkbenchSaves } from './workbenchSaves';

const draft = (emptyPrompt: string): WorkbenchSaveRequest => ({
  revision: 0, editor: 'idea', emptyPrompt, worktrees: [], activeWorktreeId: null,
});

describe('workbench save acknowledgement', () => {
  it('retries unchanged input after a failed save and does not send an acknowledged value twice', async () => {
    const writer = new WorkbenchSaves(9);
    const save = vi.fn<(request: WorkbenchSaveRequest) => Promise<void>>()
      .mockRejectedValueOnce(new Error('disk full')).mockResolvedValue(undefined);
    await expect(writer.flush(draft('new'), save)).rejects.toThrow('disk full');
    await writer.flush(draft('new'), save);
    await writer.flush(draft('new'), save);
    expect(save.mock.calls.map(([r]) => [r.writerId, r.revision])).toEqual([[9, 1], [9, 2]]);
  });

  it('fences a late save on revert and ignores its stale rejection', async () => {
    const writer = new WorkbenchSaves(2);
    let rejectPrevious!: (reason: Error) => void;
    const previous = new Promise<void>((_, reject) => { rejectPrevious = reject; });
    const save = vi.fn<(request: WorkbenchSaveRequest) => Promise<void>>()
      .mockReturnValueOnce(previous).mockResolvedValue(undefined);
    writer.seed(JSON.stringify(draft('A')));
    const first = writer.flush(draft('B'), save);
    await writer.flush(draft('B'), save);
    await writer.flush(draft('A'), save);
    rejectPrevious(new Error('superseded'));
    await first;
    await writer.flush(draft('A'), save);
    expect(save.mock.calls.map(([r]) => [r.emptyPrompt, r.revision])).toEqual([['B', 1], ['A', 2]]);
  });
});
