import { useEffect, useState } from 'react';
import { prefersReducedMotion, reducedMotionQuery } from '../desktop/accessibility';

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

function forceInstantMotion(): boolean {
  return Boolean((globalThis as { __PICKET_INSTANT_MOTION__?: boolean }).__PICKET_INSTANT_MOTION__);
}

export function isInstantMotionEnabled(): boolean {
  return forceInstantMotion() || prefersReducedMotion() || isDocumentHidden();
}

export function useInstantMotion({ respectReducedMotion = true }: { respectReducedMotion?: boolean } = {}): boolean {
  const [reduced, setReduced] = useState<boolean>(() => respectReducedMotion && prefersReducedMotion());
  const [hidden, setHidden] = useState(isDocumentHidden);

  useEffect(() => {
    if (!respectReducedMotion) return;
    const query = reducedMotionQuery();
    if (!query) return;
    const sync = () => setReduced(query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, [respectReducedMotion]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const sync = () => setHidden(isDocumentHidden());
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);

  return forceInstantMotion() || (respectReducedMotion && reduced) || hidden;
}
