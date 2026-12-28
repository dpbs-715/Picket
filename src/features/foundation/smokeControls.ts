// Smoke-only helpers for controls that can be replaced during an asynchronous Git read.
export function waitForUi(check: () => boolean, label = 'state', timeoutMs = 8000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (check()) { resolve(); return; }
    const checkUi = () => {
      if (!check()) return;
      cleanup();
      resolve();
    };
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`Workbench UI did not reach the expected state (${label}): ${document.querySelector('.footer-notice-announcement')?.textContent ?? ''}`));
    }, timeoutMs);
    const observer = new MutationObserver(checkUi);
    const cleanup = () => {
      clearTimeout(timeout);
      observer.disconnect();
      document.removeEventListener('focusin', checkUi);
      document.removeEventListener('visibilitychange', checkUi);
    };
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    document.addEventListener('focusin', checkUi);
    document.addEventListener('visibilitychange', checkUi);
  });
}

// Native buttons and Base UI menu items express disabled state differently.
// Find the live control on each update and click once, never retry a write.
export function clickWhenReady(find: () => HTMLElement | null | undefined, label: string) {
  let clicked = false;
  const blocked = ':disabled, [aria-disabled="true"], [data-disabled], [inert], [hidden]';
  return waitForUi(() => {
    if (clicked) return true; // A click can synchronously move focus and re-enter the observer.
    const control = find();
    if (!control?.isConnected || control.closest(blocked)) return false;
    clicked = true;
    control.click();
    return true;
  }, label).catch((error: Error) => {
    const blocker = find()?.closest(blocked);
    const reason = blocker ? `${blocker.tagName}.${blocker.className} (${blocker.getAttributeNames().filter((key) => key.includes('disabled') || key === 'inert' || key === 'hidden').join(', ')})` : 'not mounted';
    throw new Error(`${error.message} [control: ${reason}]`, { cause: error });
  });
}

export function clickBranchAction(action: 'checkout' | 'open-worktree') {
  const selector = `.branch-menu[data-open] .branch-inline-actions [data-branch-action="${action}"], .branch-action-menu[data-open] [data-branch-action="${action}"]`;
  return clickWhenReady(() => document.querySelector<HTMLElement>(selector), `branch-action-${action}-enabled`);
}
