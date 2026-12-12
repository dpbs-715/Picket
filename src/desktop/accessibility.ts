// Browser preferences are also needed in windows without the native window controller.
export function reducedMotionQuery(): MediaQueryList | undefined {
  return typeof window === 'undefined' ? undefined : window.matchMedia?.('(prefers-reduced-motion: reduce)');
}

export function prefersReducedMotion(): boolean {
  return reducedMotionQuery()?.matches ?? false;
}
