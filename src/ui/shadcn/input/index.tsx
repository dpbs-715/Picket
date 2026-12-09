// Adapted from shadcn/ui's Base UI Input (MIT; see ../LICENSE.md).
import { Input as InputPrimitive } from '@base-ui/react/input';
import type { ComponentProps } from 'react';
import '../shared/field-focus.css';

export function Input(props: ComponentProps<'input'>) {
  return <InputPrimitive data-slot="input" {...props} />;
}
