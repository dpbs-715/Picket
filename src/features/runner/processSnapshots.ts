import { isRunProcessActive, type RunProcessSnapshot } from '../../../shared/run-protocol';

export function isNewerProcessSnapshot(next: RunProcessSnapshot, previous: RunProcessSnapshot): boolean {
  return next.processId === previous.processId && (next.generation > previous.generation
    || (next.generation === previous.generation && next.revision > previous.revision));
}

// Command metadata is immutable within a generation. Never hide a lifecycle
// change, Clear, a first log, or a newly discovered local URL.
export function isPreviewOnly(previous: RunProcessSnapshot | undefined, next: RunProcessSnapshot): boolean {
  return previous?.status === 'running' && next.status === 'running'
    && previous.processId === next.processId && previous.generation === next.generation
    && previous.pid === next.pid && previous.logLineCount > 0 && next.logLineCount > 0
    && previous.detectedUrls.length === next.detectedUrls.length
    && previous.detectedUrls.every((url, index) => url === next.detectedUrls[index]);
}

// Rust keeps one slot per command, even after exit. A late list cannot remove a
// newly started slot, and a late command reply must not undo a restart or Clear.
export function mergeRunProcesses(current: RunProcessSnapshot[], incoming: RunProcessSnapshot[]): RunProcessSnapshot[] {
  if (incoming.length === 1) {
    const next = incoming[0];
    const index = current.findIndex((item) => item.processId === next.processId);
    if (index >= 0) {
      const previous = current[index];
      if (!isNewerProcessSnapshot(next, previous)) return current;
      if (next.generation === previous.generation && next.status === previous.status) return current.with(index, next);
    }
  }
  const slots = new Map(current.map((item) => [item.processId, item]));
  let changed = false;
  for (const next of incoming) {
    const previous = slots.get(next.processId);
    if (!previous || isNewerProcessSnapshot(next, previous)) {
      slots.set(next.processId, next);
      changed = true;
    }
  }
  if (!changed) return current;
  // A one-process preview must not move that service to the front of the tab strip.
  return [...slots.values()].sort((a, b) => Number(isRunProcessActive(b.status)) - Number(isRunProcessActive(a.status))
    || b.startedAtMs - a.startedAtMs || (a.processId < b.processId ? -1 : a.processId > b.processId ? 1 : 0));
}
