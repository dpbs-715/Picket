import { useRef, useState } from 'react';
import type { OpenGitHistoryRequest } from '../../../../shared/git-history-protocol';
import type { AppLocale } from '../../../../shared/language-protocol';
import { getMessages } from '../../../i18n';
import { targetOf, type EditorId, type Worktree } from '../state/workbench';
import type { NotifyFn } from '../types';

export function useOpenGitHistory(
  open: ((request: OpenGitHistoryRequest) => Promise<void>) | undefined,
  worktree: Worktree | undefined,
  editor: EditorId,
  locale: AppLocale,
  notify: NotifyFn,
) {
  const opening = useRef(false);
  const [busy, setBusy] = useState(false);
  return {
    busy,
    open: open && worktree ? async () => {
      if (opening.current) return;
      opening.current = true;
      setBusy(true);
      const target = targetOf(worktree);
      try {
        await open({ requestId: crypto.randomUUID(), target, editor, locale });
      } catch (error) {
        notify(error instanceof Error ? error.message : getMessages(locale).gitHistory.openFailed, target.worktreeId, { tone: 'error' });
      } finally {
        opening.current = false;
        setBusy(false);
      }
    } : undefined,
  };
}
