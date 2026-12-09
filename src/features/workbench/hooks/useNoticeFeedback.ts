import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { WORKBENCH_NOTICE_KEY, type NoticeFeedback, type NoticeItem, type NoticeKey, type NotifyFn } from '../types';

const RECEIPT_DURATION_MS = 3600;

function clearNotice(feedback: NoticeFeedback, key: NoticeKey, notice = feedback[key]): NoticeFeedback {
  if (!notice || feedback[key] !== notice) return feedback;
  const next = { ...feedback };
  delete next[key];
  return next;
}

function useReceiptExpiry(
  key: NoticeKey,
  notice: NoticeItem | undefined,
  paused: boolean,
  setFeedback: Dispatch<SetStateAction<NoticeFeedback>>,
) {
  useEffect(() => {
    if (!notice?.text || paused || notice.showModelSettings) return;
    if (notice.tone !== 'success' && notice.tone !== 'info') return;
    const timer = window.setTimeout(() => {
      setFeedback((previous) => clearNotice(previous, key, notice));
    }, RECEIPT_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [key, notice, paused, setFeedback]);
}

export function useNoticeFeedback(viewKey: string) {
  const [feedback, setFeedback] = useState<NoticeFeedback>({});
  const [pausedNotice, setPausedNotice] = useState<NoticeItem>();
  const noticeSeqRef = useRef(0);
  const viewNotice = feedback[viewKey];
  const workbenchNotice = feedback[WORKBENCH_NOTICE_KEY];
  const activeKey = workbenchNotice && (workbenchNotice.seq ?? 0) >= (viewNotice?.seq ?? 0)
    ? WORKBENCH_NOTICE_KEY : viewKey;
  const activeNotice = feedback[activeKey];
  const setNoticePaused = useCallback((paused: boolean) => {
    setPausedNotice(paused ? activeNotice : undefined);
  }, [activeNotice]);

  const notify: NotifyFn = (text, key = viewKey, options = false) => {
    if (!text) {
      setFeedback((previous) => clearNotice(previous, key));
      return;
    }
    const { showModelSettings, showOverWorkspaceStatus, tone = 'error', title, shortLabel } =
      typeof options === 'boolean' ? { showModelSettings: options } : options;
    const notice = { text, tone, seq: ++noticeSeqRef.current, title, shortLabel, showModelSettings, showOverWorkspaceStatus };
    setFeedback((previous) => ({ ...previous, [key]: notice }));
  };

  function dismissActiveNotice() {
    setNoticePaused(false);
    setFeedback((previous) => activeNotice ? clearNotice(previous, activeKey, activeNotice) : previous);
  }

  useReceiptExpiry(viewKey, viewNotice, viewNotice === pausedNotice, setFeedback);
  // Repository-list receipts keep their lifetime even if navigation changes the active worktree.
  useReceiptExpiry(WORKBENCH_NOTICE_KEY, workbenchNotice, workbenchNotice === pausedNotice, setFeedback);

  return { setFeedback, viewNotice, activeNotice, setNoticePaused, dismissActiveNotice, notify };
}
