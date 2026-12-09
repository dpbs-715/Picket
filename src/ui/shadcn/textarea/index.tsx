// Adapted from shadcn/ui's Textarea (MIT; see ../LICENSE.md).
import type { ComponentProps } from 'react';
import '../shared/field-focus.css';

export function Textarea(props: ComponentProps<'textarea'>) {
  return <textarea data-slot="textarea" {...props} />;
}
