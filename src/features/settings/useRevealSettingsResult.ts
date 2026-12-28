import { useLayoutEffect, useRef } from 'react';
import { isInstantMotionEnabled } from '../../ui/motion';

// Follow one explicit request, not background updates, progress ticks or tab mounts.
// Pass the rendered response, or null while the control is waiting for its final layout.
export function useRevealSettingsResult<T extends HTMLElement>(result: object | string | null | undefined) {
  const section = useRef<T>(null);
  const requested = useRef(false);

  useLayoutEffect(() => {
    if (!requested.current || result == null) return;
    requested.current = false;
    const target = section.current;
    const viewport = target?.closest<HTMLElement>('.settings-content');
    if (!target || !viewport) return;
    const bounds = viewport.getBoundingClientRect();
    const { top, bottom } = target.getBoundingClientRect();
    // Leave the reader alone if they scrolled away while the request was pending.
    if (top >= bounds.bottom || bottom <= bounds.bottom) return;
    viewport.scrollBy({
      top: Math.ceil(bottom - bounds.bottom),
      behavior: isInstantMotionEnabled() ? 'instant' : 'smooth',
    });
  }, [result]);

  return { section, revealNext: () => { requested.current = true; } };
}
