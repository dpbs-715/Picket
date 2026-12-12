import { AnimatePresence, LazyMotion, MotionConfig, domAnimation, m } from 'motion/react';
import type { ReactNode } from 'react';
import { useInstantMotion } from './useInstantMotion';

export { isInstantMotionEnabled, useInstantMotion } from './useInstantMotion';

export const MOTION_EASE = [0.22, 1, 0.36, 1] as const;

export const MOTION_DURATION = {
  fast: 0.11,
  base: 0.15,
  overlay: 0.17,
  window: 0.185,
} as const;

export function MotionRoot({ children }: { children: ReactNode }) {
  const instant = useInstantMotion();
  return (
    <MotionConfig reducedMotion={instant ? 'always' : 'user'}>
      <LazyMotion features={domAnimation} strict>
        {children}
      </LazyMotion>
    </MotionConfig>
  );
}

export function MotionPresence({
  children,
  initial = true,
  mode,
}: {
  children: ReactNode;
  initial?: boolean;
  mode?: 'sync' | 'wait' | 'popLayout';
}) {
  const instant = useInstantMotion();
  // Always keep AnimatePresence mounted so toggling `instant` (for example on macOS
  // Space/screen switches that fire `visibilitychange`) never changes the React element
  // type and never unmounts stateful children (modals, forms, MessageDock, popovers).
  return (
    <AnimatePresence initial={instant ? false : initial} mode={mode}>
      {children}
    </AnimatePresence>
  );
}

export function PresenceNotice({
  show,
  motionKey,
  children,
}: {
  show: boolean;
  motionKey: string;
  children: ReactNode;
}) {
  const instant = useInstantMotion();
  return (
    <AnimatePresence initial={false}>
      {show && (
        <m.div
          key={motionKey}
          className="motion-notice-shell"
          initial={instant ? false : { height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={instant ? undefined : { height: 0, opacity: 0 }}
          transition={instant ? { duration: 0 } : {
            height: { duration: MOTION_DURATION.base, ease: MOTION_EASE },
            opacity: { duration: MOTION_DURATION.fast, ease: MOTION_EASE },
          }}
          style={{ overflow: 'hidden' }}
        >
          {children}
        </m.div>
      )}
    </AnimatePresence>
  );
}

export { m };
