import { useCallback, useLayoutEffect, useRef } from 'react';
import { useInstantMotion } from '../../useInstantMotion';
import { selectionMotion } from './selectionMotion';
import './sliding-indicator.css';

interface Props {
  value: string | null;
  target: string;
  className?: string;
  slot: 'tabs-indicator' | 'toggle-group-indicator';
}

// Keep one surface for the whole track. Only its transform changes during a slide.
export function SlidingIndicator({ value, target, className, slot }: Props) {
  const ref = useRef<HTMLSpanElement>(null);
  const destination = useRef<{ left: number; width: number } | null>(null);
  const animation = useRef<Animation | undefined>(undefined);
  const instant = useInstantMotion();

  const align = useCallback((slide: boolean) => {
    const indicator = ref.current!;
    const group = indicator.parentElement!;
    const end = group.querySelector(`:scope > ${target}`)?.getBoundingClientRect();
    if (!end?.width) {
      animation.current?.cancel();
      destination.current = null;
      indicator.hidden = true;
      return;
    }

    const track = group.getBoundingClientRect();
    const left = end.left - track.left - group.clientLeft + group.scrollLeft;
    if (left === destination.current?.left && end.width === destination.current.width) return;

    // Sample before cancelling so a reversal starts at the displayed position.
    const from = slide && !indicator.hidden ? indicator.getBoundingClientRect() : null;
    animation.current?.cancel();
    destination.current = { left, width: end.width };
    indicator.hidden = false;
    indicator.style.left = `${left}px`;
    indicator.style.width = `${end.width}px`;

    // Don't fly in from an offscreen log tab while the tab strip itself scrolls.
    if (!from?.width || from.right <= track.left || from.left >= track.right
      || end.right <= track.left || end.left >= track.right) return;
    const { keyframes, duration } = selectionMotion(from, end);
    animation.current = indicator.animate(keyframes, { duration });
  }, [target]);

  useLayoutEffect(() => {
    if (instant) animation.current?.cancel();
    align(!instant);
  }, [align, value, instant]);

  // Keep the observer across selections. Font loading, a localized label or a
  // new Run count can resize the selected item or shift it via a sibling.
  useLayoutEffect(() => {
    const indicator = ref.current!;
    const observer = new ResizeObserver(() => align(false));
    for (const child of indicator.parentElement!.children) if (child !== indicator) observer.observe(child);
    return () => {
      observer.disconnect();
      animation.current?.cancel();
    };
  }, [align]);

  return <span ref={ref} className={className} data-slot={slot} aria-hidden="true" hidden />;
}
