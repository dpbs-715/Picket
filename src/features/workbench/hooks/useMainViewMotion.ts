import { useLayoutEffect, useRef, type RefObject } from 'react';
import { MOTION_DURATION, MOTION_EASE, useInstantMotion } from '../../../ui/motion';
import type { WorkbenchMainView } from '../components/ContextHeader';

export function useMainViewMotion(
  content: RefObject<HTMLDivElement | null>,
  view: WorkbenchMainView,
  worktreeId: string | undefined,
) {
  const instant = useInstantMotion();
  const previous = useRef({ view, worktreeId });

  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = { view, worktreeId };
    if (instant || last.view === view || !worktreeId || last.worktreeId !== worktreeId) return;

    const panel = content.current?.querySelector(':scope > [data-layout-mode="idle"]');
    if (!panel || content.current?.inert) return;
    // Hand off from the moving selection to the new heading. Keep rows and
    // their hit targets fixed, and never retain the previous list for an exit.
    const summary = panel.querySelector('.changes-summary .truncate, .run-panel-summary');
    const body = panel.querySelector('.changes-list, .run-services-list, .run-panel-empty');
    const easing = `cubic-bezier(${MOTION_EASE})`;
    const heading = summary?.animate([
      { transform: `translateX(${view === 'run' ? 8 : -8}px)`, opacity: 0.65 },
      { transform: 'none', opacity: 1 },
    ], { easing, duration: MOTION_DURATION.base * 1000 });
    const reveal = body?.animate([{ opacity: 0.78 }, { opacity: 1 }], { easing, duration: MOTION_DURATION.fast * 1000 });
    return () => {
      heading?.cancel();
      reveal?.cancel();
    };
  }, [content, view, worktreeId, instant]);
}
