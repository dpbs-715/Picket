import { useCallback, useEffect, useRef, useState } from 'react';
import type { RunLogLine } from '../../../shared/run-protocol';
import type { RunProcessTarget } from '../../../shared/run-process-protocol';
import type { subscribeDesktopRunLogBatch } from '../../desktop/runner';
import { applyClearToBucket, applyLogBatchToBucket, mergeLoadedLogBucket, type RunLogBucket } from './runLogBuffer';

export type SubscribeRunLogs = typeof subscribeDesktopRunLogBatch;
export type LogDeliveryIssue = 'streamFailed' | 'historyFailed' | 'unavailable';
export type LogDeliveryNotice = RunProcessTarget & {
  issue: LogDeliveryIssue;
  retrying: boolean;
  retry(): void;
};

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
  const [notice, setNotice] = useState<LogDeliveryNotice>();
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
    setNotice(undefined);
    if (!processId) { setPresented(undefined); return; }
    const target = { processId, generation };
    live.current = { id: processId, bucket: { generation, discardedSeq: 0, lines: [] } };
    let stream: ReturnType<SubscribeRunLogs> | undefined;
    let read = 0;
    const disconnect = () => {
      ++read;
      stream?.dispose();
      stream = undefined;
    };
    const refresh = async () => {
      if (document.visibilityState === 'hidden') { disconnect(); return; }
      const ticket = ++read;
      setNotice((previous) => previous && { ...previous, retrying: true });
      if (!stream) {
        const connection = subscribeLogs(target, (batch) => {
          if (stream !== connection || batch.processId !== processId || batch.generation !== generation) return;
          update(processId, generation, (previous) => applyLogBatchToBucket(previous, generation, batch.lines, batch.logLineCount));
        });
        stream = connection;
      }
      // Attach first so lines produced during the snapshot read are not lost.
      const status = await stream.setup;
      if (ticket !== read || status === 'disposed') return;
      const warn = (issue: LogDeliveryIssue) => setNotice({
        ...target, issue, retrying: false,
        retry() { if (ticket === read) void refresh(); },
      });
      if (status !== 'live') {
        // Never log the payload, command, or native error text.
        console.warn(`Run Logs subscription failed: ${status}`);
        stream = undefined;
      }
      let lines: RunLogLine[];
      try {
        lines = await loadLogs(target);
      } catch {
        if (ticket !== read) return;
        console.warn('Run Logs history could not be loaded.');
        warn(status === 'live' ? 'historyFailed' : 'unavailable');
        return;
      }
      if (ticket !== read) return;
      update(processId, generation, (previous) => mergeLoadedLogBucket(previous, generation, lines));
      if (status === 'live') setNotice(undefined);
      else warn('streamFailed');
    };
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    // A native hide/show may not produce a WebKit visibility event.
    window.addEventListener('focus', refresh);
    return () => {
      disconnect();
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      live.current = undefined;
    };
  }, [processId, generation, loadLogs, subscribeLogs, update]);

  return {
    bucket: presented && presented.id === processId && presented.bucket.generation === generation ? presented.bucket : undefined,
    notice: notice && notice.processId === processId && notice.generation === generation ? notice : undefined,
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
