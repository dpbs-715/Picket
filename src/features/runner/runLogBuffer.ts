import type { RunLogLine } from '../../../shared/run-protocol';

const MAX_RENDERED_LINES = 2000;

export interface RunLogBucket {
  generation: number;
  clearedSeq: number;
  lines: RunLogLine[];
}

function limitLogLines(lines: RunLogLine[]): RunLogLine[] {
  return lines.length > MAX_RENDERED_LINES ? lines.slice(-MAX_RENDERED_LINES) : lines;
}

export function mergeLoadedLogBucket(
  existing: RunLogBucket | undefined,
  generation: number,
  initialLines: RunLogLine[],
): RunLogBucket {
  const sameGen = existing && existing.generation === generation;
  const clearedSeq = sameGen ? existing.clearedSeq : 0;
  const filteredInitial = initialLines.filter((line) => line.seq > clearedSeq);
  const maxInitialSeq = filteredInitial.at(-1)?.seq ?? clearedSeq;
  const newerLive = sameGen
    ? existing.lines.filter((line) => line.seq > maxInitialSeq)
    : [];
  return { generation, clearedSeq, lines: limitLogLines([...filteredInitial, ...newerLive]) };
}

export function applyLogBatchToBucket(
  existing: RunLogBucket | undefined,
  batchGeneration: number,
  batchLines: RunLogLine[],
): RunLogBucket | undefined {
  if (!batchLines.length || (existing && batchGeneration < existing.generation)) return existing;
  const base = !existing || batchGeneration > existing.generation
    ? { generation: batchGeneration, clearedSeq: 0, lines: [] }
    : existing;
  const floorSeq = Math.max(base.lines.at(-1)?.seq ?? 0, base.clearedSeq);
  const fresh = batchLines.filter((line) => line.seq > floorSeq);
  if (!fresh.length) return base;
  return { ...base, lines: limitLogLines([...base.lines, ...fresh]) };
}

export function applyClearToBucket(
  existing: RunLogBucket | undefined,
  generation: number,
  watermarkSeq: number,
): RunLogBucket {
  if (existing && existing.generation > generation) return existing;
  if (!existing || existing.generation !== generation) {
    return { generation, clearedSeq: watermarkSeq, lines: [] };
  }
  const clearedSeq = Math.max(existing.clearedSeq, watermarkSeq);
  return { generation, clearedSeq, lines: existing.lines.filter((line) => line.seq > clearedSeq) };
}
