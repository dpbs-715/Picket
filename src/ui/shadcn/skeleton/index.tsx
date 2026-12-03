// Adapted from shadcn/ui's Base UI Skeleton (MIT; see ../LICENSE.md).
import type { ComponentProps } from 'react';
import './skeleton.css';

export function Skeleton(props: ComponentProps<'div'>) {
  return <div {...props} data-slot="skeleton" />;
}
