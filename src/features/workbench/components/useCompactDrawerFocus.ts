import { useCallback, useId, useLayoutEffect, useRef, type MouseEvent } from 'react';
import type { CompactDrawer } from './CompactDrawers';

// Bottom-row drawers render above their triggers so the native window can grow downwards.
export function useCompactDrawerFocus(drawer: CompactDrawer, setDrawer: (drawer: CompactDrawer) => void) {
  const drawerId = `${useId()}-${drawer}`;
  const activeTrigger = useRef<HTMLButtonElement>(null);
  const focusOnOpen = useRef(false);

  useLayoutEffect(() => {
    if (!focusOnOpen.current) return;
    focusOnOpen.current = false;
    const panel = activeTrigger.current?.ownerDocument.getElementById(drawerId);
    panel?.querySelector<HTMLElement>('button:not(:disabled), [role="checkbox"]:not([aria-disabled="true"])')
      ?.focus({ preventScroll: true });
  }, [drawerId]);

  const closeDrawer = useCallback(() => {
    const trigger = activeTrigger.current;
    if (trigger && trigger.ownerDocument.getElementById(drawerId)?.contains(trigger.ownerDocument.activeElement)) {
      trigger.focus({ preventScroll: true });
    }
    setDrawer('none');
  }, [drawerId, setDrawer]);

  function bottomTrigger(target: 'files' | 'run' | 'actions') {
    const expanded = drawer === target;
    return {
      ref: expanded ? activeTrigger : undefined,
      'aria-expanded': expanded,
      'aria-controls': expanded ? drawerId : undefined,
      onClick(event: MouseEvent<HTMLButtonElement>) {
        if (expanded) return closeDrawer();
        focusOnOpen.current = event.detail === 0;
        setDrawer(target);
      },
    };
  }

  return { drawerId, bottomTrigger, closeDrawer };
}
