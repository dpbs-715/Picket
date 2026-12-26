type Bounds = Pick<DOMRectReadOnly, 'left' | 'width'>;

// Move the leading edge first. On contact, hold that edge against the destination
// and let the trailing edge compress and rebound, even at the ends of the track.
export function selectionMotion(from: Bounds, to: Bounds) {
  const delta = from.left - to.left;
  const travel = (to.width - from.width) / 2 - delta;
  const distance = Math.abs(travel);
  const duration = distance < 20 ? 120 + 5 * distance : Math.min(290, 210 + distance / 4);
  const stretch = Math.min(16, 0.18 * Math.min(from.width, to.width), distance * 0.2);
  const compression = Math.min(6, stretch * 0.6);
  const leadingEdge = travel > 0 ? 1 : 0;

  function pose(progress: number, extra: number, anchor: number) {
    const width = from.width + (to.width - from.width) * progress + extra;
    const x = delta * (1 - progress) - extra * anchor;
    return `translateX(${x}px) scaleX(${width / to.width})`;
  }

  const keyframes: Keyframe[] = [
    { transform: pose(0, 0, 0), easing: 'cubic-bezier(.36,.06,.68,.58)' },
    { offset: 0.26, transform: pose(0.54, stretch, 0.5), easing: 'cubic-bezier(.28,.5,.5,1)' },
    { offset: 0.59, transform: pose(1, -compression, leadingEdge), easing: 'cubic-bezier(.32,0,.4,1)' },
    { offset: 0.81, transform: pose(1, compression * 0.45, leadingEdge), easing: 'ease-in-out' },
    { transform: 'translateX(0px) scaleX(1)' },
  ];
  return { keyframes, duration };
}
