import type { MotionProps } from 'motion/react';
import { MOTION_DURATION, MOTION_EASE } from '../../ui/motion';

type HistoryMotion = Pick<MotionProps, 'initial' | 'animate' | 'exit' | 'transition'>;

export function historySwapMotion(animated: boolean): HistoryMotion {
  return {
    initial: animated ? { opacity: 0 } : false,
    animate: { opacity: 1 },
    exit: animated ? { opacity: 0, transition: { duration: MOTION_DURATION.fast, ease: 'easeInOut' } } : undefined,
    transition: animated ? { duration: MOTION_DURATION.window, ease: 'easeOut' } : { duration: 0 },
  };
}

export function historyPendingMotion(animated: boolean): HistoryMotion {
  return {
    initial: animated ? { opacity: 0 } : false,
    animate: { opacity: 1 },
    transition: animated ? { delay: MOTION_DURATION.base, duration: MOTION_DURATION.fast, ease: MOTION_EASE } : { duration: 0 },
  };
}
