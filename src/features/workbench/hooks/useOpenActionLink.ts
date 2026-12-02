import { useRef, useState } from 'react';
import type { OpenActionLinkRequest } from '../../../../shared/custom-action-protocol';
import type { AppLocale } from '../../../../shared/language-protocol';
import { getMessages } from '../../../i18n';
import type { ActiveActionRun } from '../state/workbench';
import type { NotifyFn } from '../types';

export function useOpenActionLink(
  open: ((request: OpenActionLinkRequest) => Promise<void>) | undefined,
  run: ActiveActionRun | undefined,
  locale: AppLocale,
  notify: NotifyFn,
) {
  const opening = useRef(false);
  const [openingUrl, setOpeningUrl] = useState<string>();
  return {
    openingUrl,
    open: open ? async (url: string) => {
      if (opening.current) return;
      const fallback = getMessages(locale).dock.openLinkFailed;
      if (!run) {
        notify(fallback);
        return;
      }
      const { runId, frozenTarget: target } = run;
      opening.current = true;
      setOpeningUrl(url);
      try {
        await open({ target, runId, url, locale });
      } catch (error) {
        notify(error instanceof Error ? error.message : fallback, target.worktreeId);
      } finally {
        opening.current = false;
        setOpeningUrl(undefined);
      }
    } : undefined,
  };
}
