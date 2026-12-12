import { useCallback, useEffect, useRef, useState } from 'react';
import type { RunProcessSnapshot } from '../../../shared/run-protocol';
import { mergeRunProcesses } from './processSnapshots';

export function useRunSnapshots(
  list?: () => Promise<RunProcessSnapshot[]>,
  subscribe?: (receive: (snapshots: RunProcessSnapshot[]) => void) => () => void,
) {
  const [processes, setProcesses] = useState<RunProcessSnapshot[]>([]);
  const latest = useRef(processes);
  const merge = useCallback((incoming: RunProcessSnapshot[]) => {
    latest.current = mergeRunProcesses(latest.current, incoming);
    setProcesses(latest.current);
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
    const unsubscribe = subscribe?.(receive);
    void list?.().then(receive).catch(() => {});
    return () => { connected = false; unsubscribe?.(); };
  }, [list, merge, subscribe]);
  return { processes, upsertProcess };
}
