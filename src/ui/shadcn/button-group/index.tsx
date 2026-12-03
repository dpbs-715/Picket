// Adapted from shadcn/ui's Base UI Button Group (MIT; see ../LICENSE.md).
import type { ComponentProps } from 'react';
import './button-group.css';

export function ButtonGroup(props: ComponentProps<'div'>) {
  return <div role="group" {...props} data-slot="button-group" />;
}
