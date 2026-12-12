import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RunProcessSnapshot } from '../../../shared/run-protocol';
import { isPreviewOnly, mergeRunProcesses } from './processSnapshots';

export function useRunSnapshots(
  list?: () => Promise<RunProcessSnapshot[]>,
  subscribe?: (receive: (snapshots: RunProcessSnapshot[]) => void) => (() => void) | Promise<() => void>,
  previewWorktreeId: string | null = null,
) {
  const [processes, setProcesses] = useState<RunProcessSnapshot[]>([]);
  const latest = useRef(processes);
  const visiblePreviews = useRef(previewWorktreeId);
  useLayoutEffect(() => {
    visiblePreviews.current = previewWorktreeId;
    if (previewWorktreeId) setProcesses(latest.current);
  }, [previewWorktreeId]);
  const merge = useCallback((incoming: RunProcessSnapshot[]) => {
    const previous = latest.current;
    const merged = mergeRunProcesses(previous, incoming);
    if (previous === merged) return;
    latest.current = merged;
    // Keep the latest revision for stale-reply checks without repainting Git
    // or an unrelated Run workspace for every preview line.
    if (incoming.length === 1 && incoming[0].worktreeId !== visiblePreviews.current
      && isPreviewOnly(previous.find((p) => p.processId === incoming[0].processId), incoming[0])) return;
    setProcesses(merged);
  }, []);
  const upsertProcess = useCallback((snapshot: RunProcessSnapshot) => {
    merge([snapshot]);
    // A newer event may already have arrived before the IPC reply. Return the
    // observed instance so callers do not announce a stale success or delete it.
    return latest.current.find((item) => item.processId === snapshot.processId)!;
  }, [merge]);
  useEffect(() => {
    let connected = true;
    const receive = (next: RunProcessSnapshot[]) => {
      if (connected) merge(next);
    };
    let unsubscribe: (() => void) | undefined;
    const refresh = () => { void list?.().then(receive).catch(() => {}); };
    // Deltas cannot repair a missed start. Install the listener before the
    // initial list; a late list is still ordered by generation and revision.
    void Promise.resolve(subscribe?.(receive)).catch(() => undefined).then((stop) => {
      if (!connected) { stop?.(); return; }
      unsubscribe = stop;
      refresh();
      // Native preview updates pause while the main window is hidden.
      window.addEventListener('focus', refresh);
    });
    return () => {
      connected = false;
      window.removeEventListener('focus', refresh);
      unsubscribe?.();
    };
  }, [list, merge, subscribe]);
  return { processes, upsertProcess };
}
