import type {
  GetSkillsStateRequest,
  ResetSkillsRequest,
  SkillCatalogItem,
  SkillsStateSnapshot,
  SyncSkillsRequest,
  UpdateEnabledSkillsRequest,
} from './generated';

export const SKILLS_PROTOCOL_VERSION = 1;

export const DEFAULT_SKILLS_SOURCE_REPO = 'https://github.com/dpbs-715/skills';

export const DEFAULT_GIT_SKILLS = [
  'commit',
  'push',
  'cpush',
  'dcr',
  'create-issues',
  'create-pr',
  'review-pr',
  'submit',
] as const;

export type SkillEntrySource = SkillCatalogItem['source'];
export type {
  GetSkillsStateRequest,
  ResetSkillsRequest,
  SkillCatalogItem,
  SkillsStateSnapshot,
  SyncSkillsRequest,
  UpdateEnabledSkillsRequest,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function decodeSkillsStateSnapshot(value: unknown): SkillsStateSnapshot {
  if (!isRecord(value)
    || value.protocolVersion !== SKILLS_PROTOCOL_VERSION
    || (value.mode !== 'bundled' && value.mode !== 'synced')
    || typeof value.sourceRepo !== 'string' || !value.sourceRepo.trim()
    || typeof value.defaultSourceRepo !== 'string' || !value.defaultSourceRepo.trim()
    || !(value.sourceCommit === undefined || value.sourceCommit === null || typeof value.sourceCommit === 'string')
    || !(value.syncedAt === undefined || value.syncedAt === null || typeof value.syncedAt === 'string')
    || !Array.isArray(value.skills)) {
    throw new Error('Desktop skills status protocol mismatch.');
  }
  const skills: SkillCatalogItem[] = value.skills.map((raw) => {
    if (!isRecord(raw)
      || typeof raw.name !== 'string' || !raw.name.trim()
      || typeof raw.description !== 'string'
      || typeof raw.enabled !== 'boolean'
      || typeof raw.builtIn !== 'boolean'
      || (raw.source !== 'bundled' && raw.source !== 'synced')
      || typeof raw.fileCount !== 'number' || !Number.isInteger(raw.fileCount)
      || typeof raw.referenceCount !== 'number' || !Number.isInteger(raw.referenceCount) || raw.referenceCount < 0
      || (raw.unavailableReason === undefined
        ? raw.fileCount < 1
        : typeof raw.unavailableReason !== 'string' || !raw.unavailableReason.trim()
          || value.mode !== 'synced' || raw.source !== 'synced' || raw.enabled
          || raw.fileCount !== 0 || raw.referenceCount !== 0)) {
      throw new Error('Desktop skill catalog entry protocol mismatch.');
    }
    return {
      name: raw.name.trim(),
      description: raw.description,
      enabled: raw.enabled,
      builtIn: raw.builtIn,
      source: raw.source,
      fileCount: raw.fileCount,
      referenceCount: raw.referenceCount,
      ...(typeof raw.unavailableReason === 'string' ? { unavailableReason: raw.unavailableReason.trim() } : {}),
    };
  });
  return {
    protocolVersion: SKILLS_PROTOCOL_VERSION,
    mode: value.mode,
    sourceRepo: value.sourceRepo.trim(),
    defaultSourceRepo: value.defaultSourceRepo.trim(),
    ...(typeof value.sourceCommit === 'string' && value.sourceCommit.trim()
      ? { sourceCommit: value.sourceCommit.trim() }
      : {}),
    ...(typeof value.syncedAt === 'string' && value.syncedAt.trim()
      ? { syncedAt: value.syncedAt.trim() }
      : {}),
    skills,
  };
}
