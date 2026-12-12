import type { WorkbenchSaveRequest } from '../../../../shared/workbench-persistence-protocol';

/** A writer lives for exactly one workbench connection. Only an acknowledged save is clean. */
export class WorkbenchSaves {
  private revision = 0;
  private confirmed?: string;
  private pending?: string;
  private readonly writerId?: number;

  constructor(writerId?: number) {
    this.writerId = writerId;
  }

  seed(key: string) {
    if (this.revision === 0) this.confirmed = key;
  }

  needsSave(key: string) {
    // Reverting to A while B is in flight must send a newer A, even when A was last on disk.
    return key !== (this.pending ?? this.confirmed);
  }

  async flush(snapshot: WorkbenchSaveRequest, save: (request: WorkbenchSaveRequest) => Promise<void>) {
    const key = JSON.stringify(snapshot);
    if (!this.needsSave(key)) return;
    const revision = ++this.revision;
    this.pending = key;
    try {
      await save({ ...snapshot, revision, ...(this.writerId !== undefined ? { writerId: this.writerId } : {}) });
      if (revision === this.revision) this.confirmed = key;
    } catch (error) {
      if (revision !== this.revision) return;
      // A superseded request might still have reached disk. Retry the current snapshot
      // on the next change, focus or pagehide, including a return to the old value.
      this.confirmed = undefined;
      throw error;
    } finally {
      if (revision === this.revision) this.pending = undefined;
    }
  }
}
