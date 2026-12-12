import type { RunLogBatchEvent, RunLogLine, RunProcessLogsReply, RunProcessSnapshot } from './generated';

export type RunProcessTarget = Pick<RunProcessSnapshot, 'processId' | 'generation'>;

export function runTarget({ processId, generation }: RunProcessTarget): RunProcessTarget {
  return { processId, generation };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
export function isRunProcessTarget(value: unknown): value is Record<string, unknown> & RunProcessTarget {
  return record(value) && typeof value.processId === 'string' && value.processId.length > 0
    && count(value.generation) && value.generation > 0;
}
function validLogState(value: Record<string, unknown>) {
  return isRunProcessTarget(value) && count(value.logLineCount)
    && Array.isArray(value.detectedUrls) && value.detectedUrls.every((url) => typeof url === 'string');
}
function validLines(value: unknown): value is RunLogLine[] {
  return Array.isArray(value) && value.every((line) => record(line) && count(line.seq) && line.seq > 0
    && count(line.timestampMs) && typeof line.text === 'string'
    && (line.stream === 'stdout' || line.stream === 'stderr' || line.stream === 'system'));
}

export function decodeRunProcessSnapshot(value: unknown): RunProcessSnapshot {
  if (!record(value) || !validLogState(value) || !count(value.revision) || !count(value.startedAtMs)
    || !['repositoryId', 'repositoryName', 'worktreeId', 'worktreeLabel', 'commandId', 'label', 'command', 'cwd'].every((key) => typeof value[key] === 'string')
    || !['starting', 'running', 'stopping', 'exited', 'failed'].includes(value.status as string)
    || !['pid', 'signal', 'endedAtMs'].every((key) => value[key] === undefined || count(value[key]))
    || (value.exitCode !== undefined && !Number.isSafeInteger(value.exitCode))
    || !['lastLogLine', 'errorMessage'].every((key) => value[key] === undefined || typeof value[key] === 'string')) {
    throw new Error('Invalid run process snapshot.');
  }
  return value as RunProcessSnapshot;
}

export function decodeRunProcesses(value: unknown): RunProcessSnapshot[] {
  if (!Array.isArray(value)) throw new Error('Invalid process list.');
  const snapshots = value.map(decodeRunProcessSnapshot);
  if (new Set(snapshots.map((s) => s.processId)).size !== snapshots.length) throw new Error('Duplicate process ID.');
  return snapshots;
}

export function decodeRunLogs(value: unknown, target: RunProcessTarget): RunProcessLogsReply {
  if (!record(value) || !validLines(value.lines)) throw new Error('Invalid run logs.');
  if (value.process === undefined && !value.lines.length) return { lines: [] };
  const process = decodeRunProcessSnapshot(value.process);
  if (process.processId !== target.processId || process.generation !== target.generation) throw new Error('Stale run logs.');
  return { process, lines: value.lines };
}

export function decodeRunLogBatch(value: unknown): RunLogBatchEvent {
  if (!record(value) || !validLogState(value) || !validLines(value.lines)) throw new Error('Invalid run log batch.');
  return value as RunLogBatchEvent;
}
