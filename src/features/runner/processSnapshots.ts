import type { RunProcessSnapshot } from '../../../shared/run-protocol';

export function isNewerProcessSnapshot(next: RunProcessSnapshot, previous: RunProcessSnapshot): boolean {
  return next.processId === previous.processId && (next.generation > previous.generation
    || (next.generation === previous.generation && next.revision > previous.revision));
}

// Rust keeps one slot per command, even after exit. A late list cannot remove a
// newly started slot, and a late command reply must not undo a restart or Clear.
export function mergeRunProcesses(current: RunProcessSnapshot[], incoming: RunProcessSnapshot[]): RunProcessSnapshot[] {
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
  const ordered = incoming.map((item) => slots.get(item.processId)!);
  for (const next of incoming) slots.delete(next.processId);
  return [...ordered, ...slots.values()];
}
