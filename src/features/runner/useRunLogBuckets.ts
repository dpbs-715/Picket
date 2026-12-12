import { useCallback, useEffect, useRef, useState } from 'react';
import type { RunLogBatchEvent, RunLogLine } from '../../../shared/run-protocol';
import type { RunProcessTarget } from '../../../shared/run-process-protocol';
import { applyClearToBucket, applyLogBatchToBucket, mergeLoadedLogBucket, type RunLogBucket } from './runLogBuffer';

export type SubscribeRunLogs = (
  target: RunProcessTarget,
  receive: (batch: RunLogBatchEvent) => void,
  ready: () => void,
) => () => void;

type ActiveTail = { id: string; bucket: RunLogBucket };

export function useRunLogBuckets(
  processId: string | undefined,
  generation: number,
  loadLogs: (target: RunProcessTarget) => Promise<RunLogLine[]>,
  subscribeLogs: SubscribeRunLogs,
) {
  // Rust owns replay for inactive tabs. Keep only the displayed instance here.
  const live = useRef<ActiveTail | undefined>(undefined);
  const [presented, setPresented] = useState<ActiveTail>();
  const frame = useRef<number | null>(null);

  const update = useCallback((id: string, instance: number, merge: (previous: RunLogBucket) => RunLogBucket | undefined) => {
    const tail = live.current;
    if (!tail || tail.id !== id || tail.bucket.generation !== instance) return;
    const next = merge(tail.bucket);
    if (!next || next === tail.bucket) return;
    live.current = { id, bucket: next };
    frame.current ??= requestAnimationFrame(() => {
      frame.current = null;
      setPresented(live.current);
    });
  }, []);

  useEffect(() => {
    if (!processId) { setPresented(undefined); return; }
    const target = { processId, generation };
    live.current = { id: processId, bucket: { generation, discardedSeq: 0, lines: [] } };
    let detach: (() => void) | undefined;
    let connection = 0;
    let ready = false;
    let read = 0;
    const reload = () => {
      if (!ready) return;
      const ticket = ++read;
      void loadLogs(target).then((lines) => {
        if (ticket === read) update(processId, generation, (previous) => mergeLoadedLogBucket(previous, generation, lines));
      }).catch(() => {});
    };
    const disconnect = () => {
      ++connection;
      ++read;
      ready = false;
      detach?.();
      detach = undefined;
    };
    const syncVisibility = () => {
      if (document.visibilityState === 'hidden') { disconnect(); return; }
      if (detach) return;
      const current = ++connection;
      detach = subscribeLogs(target, (batch) => {
        if (current !== connection || batch.processId !== processId || batch.generation !== generation) return;
        update(processId, generation, (previous) => applyLogBatchToBucket(previous, generation, batch.lines, batch.logLineCount));
      }, () => {
        if (current !== connection) return;
        ready = true;
        reload();
      });
    };
    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    // A native hide/show may not produce a WebKit visibility event.
    window.addEventListener('focus', reload);
    return () => {
      disconnect();
      document.removeEventListener('visibilitychange', syncVisibility);
      window.removeEventListener('focus', reload);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      live.current = undefined;
    };
  }, [processId, generation, loadLogs, subscribeLogs, update]);

  return {
    bucket: presented && presented.id === processId && presented.bucket.generation === generation ? presented.bucket : undefined,
    lastReceivedSeq(id: string, forGeneration: number) {
      const tail = live.current;
      return tail?.id === id && tail.bucket.generation === forGeneration
        ? (tail.bucket.lines.at(-1)?.seq ?? tail.bucket.discardedSeq) : 0;
    },
    clearThrough(id: string, forGeneration: number, seq: number) {
      update(id, forGeneration, (previous) => applyClearToBucket(previous, forGeneration, seq));
    },
  };
}
