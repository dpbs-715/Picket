import type { AppLocale } from '../../../../shared/language-protocol';
import { getMessages } from '../../../i18n/messages';
import type { Worktree } from './types';

export function describeRemoteStatus(worktree: Worktree, locale: AppLocale) {
  const t = getMessages(locale).header;
  const { remote, readError } = worktree;
  if (readError) {
    return { shortLabel: t.remoteUnknownShort, summary: t.remoteUnknown, reason: readError };
  }
  if (remote.kind !== 'tracked') {
    return remote.kind === 'missing'
      ? { shortLabel: t.noRemoteTargetShort, summary: t.noRemoteTarget, reason: remote.reason }
      : { shortLabel: t.remoteUnknownShort, summary: t.remoteUnknown, reason: remote.reason };
  }

  const differences = [
    remote.ahead > 0 ? t.commitsToPush(remote.ahead) : '',
    remote.behind > 0 ? t.commitsToPull(remote.behind) : '',
  ].filter(Boolean).join(' · ');
  const summary = differences || t.noCommitDifferences;
  return { tracked: remote, summary: remote.localOnly ? t.basedOnLocalRecords(summary) : summary };
}

export function pendingPushText(worktree: Worktree, locale: AppLocale): string | undefined {
  const { remote } = worktree;
  if (worktree.readError || remote.kind !== 'tracked' || remote.ahead === 0) return;
  const t = getMessages(locale).header;
  const text = t.commitsToPush(remote.ahead);
  return remote.localOnly ? t.basedOnLocalRecords(text) : text;
}
