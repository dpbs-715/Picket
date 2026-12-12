import { useCallback, useEffect, useRef, useState } from 'react';
import type { RunLogBatchEvent, RunLogLine } from '../../../shared/run-protocol';
import type { RunProcessTarget } from '../../../shared/run-process-protocol';
import { applyClearToBucket, applyLogBatchToBucket, mergeLoadedLogBucket, type RunLogBucket } from './runLogBuffer';

export function useRunLogBuckets(
  processId: string | undefined,
  generation: number,
  loadLogs: (target: RunProcessTarget) => Promise<RunLogLine[]>,
  subscribeLogs: (receive: (batch: RunLogBatchEvent) => void) => () => void,
) {
  const live = useRef(new Map<string, RunLogBucket>());
  const [presented, setPresented] = useState<ReadonlyMap<string, RunLogBucket>>(() => new Map());
  const frame = useRef<number | null>(null);
  const mounted = useRef(false);

  const update = useCallback((id: string, merge: (previous?: RunLogBucket) => RunLogBucket | undefined) => {
    if (!mounted.current) return;
    const previous = live.current.get(id);
    const next = merge(previous);
    if (!next || next === previous) return;
    // Keep the live tail bounded even when the window is hidden and cannot paint.
    live.current.set(id, next);
    frame.current ??= requestAnimationFrame(() => {
      frame.current = null;
      setPresented(new Map(live.current));
    });
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, []);

  useEffect(() => subscribeLogs((batch) => {
    update(batch.processId, (previous) => applyLogBatchToBucket(previous, batch.generation, batch.lines, batch.logLineCount));
  }), [subscribeLogs, update]);

  useEffect(() => {
    if (!processId) return;
    let active = true;
    update(processId, (previous) => previous && previous.generation < generation
      ? { generation, discardedSeq: 0, lines: [] }
      : previous);
    void loadLogs({ processId, generation }).then((lines) => {
      if (!active) return;
      update(processId, (previous) => previous && previous.generation > generation
        ? previous
        : mergeLoadedLogBucket(previous, generation, lines));
    }).catch(() => {});
    return () => { active = false; };
  }, [processId, generation, loadLogs, update]);

  const bucket = processId ? presented.get(processId) : undefined;
  return {
    bucket: bucket?.generation === generation ? bucket : undefined,
    lastReceivedSeq(id: string, forGeneration: number) {
      const current = live.current.get(id);
      return current?.generation === forGeneration ? (current.lines.at(-1)?.seq ?? current.discardedSeq) : 0;
    },
    clearThrough(id: string, forGeneration: number, seq: number) {
      update(id, (previous) => applyClearToBucket(previous, forGeneration, seq));
    },
  };
}
