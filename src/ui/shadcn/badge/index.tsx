// Adapted from shadcn/ui's Base UI Badge (MIT; see ../LICENSE.md).
import type { ComponentProps } from 'react';
import './badge.css';

export function Badge(props: ComponentProps<'span'>) {
  return <span {...props} data-slot="badge" />;
}
