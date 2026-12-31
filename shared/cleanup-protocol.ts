import type { BuildDirectorySize, CleanupEstimate, CleanupGroup, CleanupPreview, CleanupReport, CleanupSelection } from './generated';

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 0xffff_ffff;
}

function group(value: unknown): CleanupGroup {
  if (!value || typeof value !== 'object' || !('count' in value) || !count(value.count)
    || !('revision' in value) || typeof value.revision !== 'string' || !/^[a-f0-9]{64}$/.test(value.revision)) {
    throw new Error('Invalid cleanup group');
  }
  return { count: value.count, revision: value.revision };
}

function bytes(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid cleanup size');
  return value;
}

function estimate(value: unknown): CleanupEstimate | null {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || !('group' in value) || !('bytes' in value)) {
    throw new Error('Invalid cleanup estimate');
  }
  return { group: group(value.group), bytes: bytes(value.bytes) };
}

function buildSize(value: unknown): BuildDirectorySize {
  if (!value || typeof value !== 'object' || !('directory' in value) || typeof value.directory !== 'string'
    || !['target/debug', 'target/release', 'target-smoke'].includes(value.directory) || !('bytes' in value)) {
    throw new Error('Invalid build directory');
  }
  return { directory: value.directory, bytes: bytes(value.bytes) };
}

export function decodeCleanupPreview(value: unknown): CleanupPreview {
  if (!value || typeof value !== 'object' || !('temporary' in value) || !('history' in value)
    || !('builds' in value) || !Array.isArray(value.builds)) {
    throw new Error('Invalid cleanup preview');
  }
  const builds = value.builds.map(buildSize);
  if (new Set(builds.map((build) => build.directory)).size !== builds.length) throw new Error('Duplicate build directory');
  return { temporary: estimate(value.temporary), history: estimate(value.history), builds };
}

export function decodeCleanupReport(value: unknown, request: CleanupSelection): CleanupReport {
  const expectedFiles = request.temporary?.count ?? 0;
  const expectedSessions = request.history?.count ?? 0;
  if (!value || typeof value !== 'object'
    || !('temporaryRemoved' in value) || !count(value.temporaryRemoved) || value.temporaryRemoved > expectedFiles
    || !('removedRunIds' in value) || !Array.isArray(value.removedRunIds) || value.removedRunIds.length > expectedSessions
    || !value.removedRunIds.every((id) => typeof id === 'string' && id.trim())
    || new Set(value.removedRunIds).size !== value.removedRunIds.length
    || !('failed' in value) || typeof value.failed !== 'boolean'
    || !('skipped' in value) || !count(value.skipped)
    || value.temporaryRemoved + value.removedRunIds.length + value.skipped !== expectedFiles + expectedSessions) {
    throw new Error('Invalid cleanup result');
  }
  return { temporaryRemoved: value.temporaryRemoved, removedRunIds: value.removedRunIds, skipped: value.skipped, failed: value.failed };
}
