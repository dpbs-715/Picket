import type { RunLogLine } from '../../../shared/run-protocol';

const MAX_BUFFERED_LINES = 2000;

export interface RunLogBucket {
  generation: number;
  discardedSeq: number;
  lines: RunLogLine[];
}

function limitLogBucket(generation: number, discardedSeq: number, lines: RunLogLine[]): RunLogBucket {
  const excess = lines.length - MAX_BUFFERED_LINES;
  return excess > 0
    ? { generation, discardedSeq: Math.max(discardedSeq, lines[excess - 1].seq), lines: lines.slice(excess) }
    : { generation, discardedSeq, lines };
}

export function mergeLoadedLogBucket(
  existing: RunLogBucket | undefined,
  generation: number,
  initialLines: RunLogLine[],
): RunLogBucket {
  const live = existing?.generation === generation ? existing : undefined;
  const discardedSeq = Math.max(live?.discardedSeq ?? 0, (initialLines[0]?.seq ?? 1) - 1);
  const filteredInitial = initialLines.filter((line) => line.seq > discardedSeq);
  const maxInitialSeq = filteredInitial.at(-1)?.seq ?? discardedSeq;
  const newerLive = live?.lines.filter((line) => line.seq > maxInitialSeq) ?? [];
  return limitLogBucket(generation, discardedSeq, [...filteredInitial, ...newerLive]);
}

export function applyLogBatchToBucket(
  existing: RunLogBucket | undefined,
  batchGeneration: number,
  batchLines: RunLogLine[],
  retainedCount = MAX_BUFFERED_LINES,
): RunLogBucket | undefined {
  const lastBatchSeq = batchLines.at(-1)?.seq;
  if (lastBatchSeq === undefined || (existing && batchGeneration < existing.generation)) return existing;
  const base = existing?.generation === batchGeneration ? existing : undefined;
  const lastSeenSeq = Math.max(base?.lines.at(-1)?.seq ?? 0, base?.discardedSeq ?? 0);
  if (lastBatchSeq <= lastSeenSeq) return base;

  // Rust also evicts by byte size. Its retained line count tells us how far back this tail goes.
  const discardedSeq = Math.max(base?.discardedSeq ?? 0, lastBatchSeq - retainedCount);
  const kept = base?.lines.filter((line) => line.seq > discardedSeq) ?? [];
  const fresh = batchLines.filter((line) => line.seq > Math.max(lastSeenSeq, discardedSeq));
  return limitLogBucket(batchGeneration, discardedSeq, [...kept, ...fresh]);
}

export function applyClearToBucket(
  existing: RunLogBucket | undefined,
  generation: number,
  watermarkSeq: number,
): RunLogBucket {
  if (existing && existing.generation > generation) return existing;
  if (!existing || existing.generation !== generation) {
    return { generation, discardedSeq: watermarkSeq, lines: [] };
  }
  const discardedSeq = Math.max(existing.discardedSeq, watermarkSeq);
  return { generation, discardedSeq, lines: existing.lines.filter((line) => line.seq > discardedSeq) };
}
