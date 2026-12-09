import type { CloneDestinationReply, ClonePhase, CloneProgress, CloneRepositoryReply } from './generated';
import { decodeGitReadReply } from './git-read-protocol';

const CLONE_PHASES = ['connecting', 'receiving', 'resolving', 'checkingOut', 'opening'] as const satisfies readonly ClonePhase[];
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const absolutePath = (value: unknown): value is string => typeof value === 'string' && value.startsWith('/') && !value.includes('\0');

function protocolMismatch(): never { throw new Error('Desktop repository clone protocol mismatch. Please restart the app and try again.'); }

export function decodeCloneDestination(value: unknown, requestId: string): CloneDestinationReply {
  if (!isRecord(value) || value.protocolVersion !== 1 || value.requestId !== requestId) return protocolMismatch();
  const destination = value.destination;
  if (destination !== null && (!isRecord(destination) || typeof destination.token !== 'string'
    || !destination.token || !absolutePath(destination.path))) return protocolMismatch();
  return value as CloneDestinationReply;
}

export function decodeCloneProgress(value: unknown): CloneProgress | undefined {
  if (!isRecord(value) || !CLONE_PHASES.some((phase) => phase === value.phase)) return;
  if (value.percent !== null && (typeof value.percent !== 'number' || !Number.isInteger(value.percent)
    || value.percent < 0 || value.percent > 100 || value.phase === 'connecting' || value.phase === 'opening')) return;
  return { phase: value.phase as ClonePhase, percent: value.percent };
}

export function decodeCloneReply(value: unknown, requestId: string): CloneRepositoryReply {
  if (!isRecord(value) || value.protocolVersion !== 1 || value.requestId !== requestId || !isRecord(value.outcome)) return protocolMismatch();
  if (value.outcome.kind === 'cancelled') return { protocolVersion: 1, requestId, outcome: { kind: 'cancelled' } };
  const { kind, path, snapshot: rawSnapshot } = value.outcome;
  if (kind !== 'cloned' || !absolutePath(path)) return protocolMismatch();
  const { snapshot } = decodeGitReadReply({ protocolVersion: 1, requestId, snapshot: rawSnapshot });
  if (snapshot && !snapshot.worktrees.some((tree) => tree.worktreeId === snapshot.activeWorktreeId && tree.path === path)) return protocolMismatch();
  return { protocolVersion: 1, requestId, outcome: { kind: 'cloned', path, snapshot } };
}
