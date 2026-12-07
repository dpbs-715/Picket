import { useCallback, useEffect, useRef, useState } from 'react';
import type { NoticeItem, NotifyOptions } from '../types';

export function useNoticeFeedback(viewKey: string) {
  const [feedback, setFeedback] = useState<Record<string, NoticeItem>>({});
  const [pausedNotice, setPausedNotice] = useState<NoticeItem>();
  const noticeSeqRef = useRef(0);
  const activeNotice = feedback[viewKey];
  const setNoticePaused = useCallback((paused: boolean) => {
    setPausedNotice(paused ? activeNotice : undefined);
  }, [activeNotice]);

  function notify(text: string, key = viewKey, options: NotifyOptions = false) {
    const { showModelSettings, showWhileBusy, tone = 'error', title, shortLabel } =
      typeof options === 'boolean' ? { showModelSettings: options } : options;
    noticeSeqRef.current += 1;
    const seq = noticeSeqRef.current;
    setFeedback((previous) => ({
      ...previous,
      [key]: text ? { text, tone, seq, title, shortLabel, showModelSettings, showWhileBusy } : { text: '' },
    }));
  }

  useEffect(() => {
    if (!activeNotice?.text || activeNotice === pausedNotice || activeNotice.showModelSettings) return;
    if (activeNotice.tone !== 'success' && activeNotice.tone !== 'info') return;
    const noticeKey = viewKey;
    const noticeSeq = activeNotice.seq;
    const timer = window.setTimeout(() => {
      setFeedback((previous) => {
        const current = previous[noticeKey];
        if (!current || current.seq !== noticeSeq) return previous;
        return { ...previous, [noticeKey]: { text: '' } };
      });
    }, 3600);
    return () => window.clearTimeout(timer);
  }, [activeNotice, pausedNotice, viewKey]);

  return {
    feedback,
    setFeedback,
    activeNotice,
    setNoticePaused,
    notify,
  };
}
