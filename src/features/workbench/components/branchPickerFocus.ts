import type { FocusEvent, KeyboardEvent, PointerEvent } from 'react';

const pointerFocusAttribute = 'data-branch-pointer-focus';

function clearPointerFocus(event: FocusEvent<HTMLElement> | KeyboardEvent<HTMLElement>) {
  if (event.target instanceof Element) event.target.removeAttribute(pointerFocusAttribute);
}

export const branchPickerFocusEvents = {
  onPointerDownCapture(event: PointerEvent<HTMLElement>) {
    const button = event.target instanceof Element ? event.target.closest('button') : null;
    // WebKit can keep :focus-visible when the mouse clicks the already focused button.
    if (button && button === button.ownerDocument.activeElement) button.setAttribute(pointerFocusAttribute, '');
  },
  onBlurCapture: clearPointerFocus,
  onKeyDownCapture: clearPointerFocus,
};

export function restoreBranchTriggerFocus(trigger: HTMLButtonElement | null, reason: 'escape' | 'selection') {
  if (!trigger) return;
  const doc = trigger.ownerDocument;
  const pickerId = trigger.getAttribute('aria-controls');
  const focused = doc.activeElement;
  if (pickerId && focused && doc.getElementById(pickerId)?.contains(focused)
      && (reason === 'escape' || focused.matches(`:focus-visible:not([${pointerFocusAttribute}])`))) {
    trigger.focus({ preventScroll: true });
  }
}
