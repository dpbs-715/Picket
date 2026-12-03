// Adapted from shadcn/ui's Base UI Checkbox (MIT; see ../LICENSE.md).
import { Checkbox as CheckboxPrimitive } from '@base-ui/react/checkbox';
import './checkbox.css';

export function Checkbox({ children, ...props }: CheckboxPrimitive.Root.Props) {
  return (
    <CheckboxPrimitive.Root data-slot="checkbox" {...props}>
      <CheckboxPrimitive.Indicator data-slot="checkbox-indicator">
        <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path data-checkmark d="m3.5 8 3 3 6-6" />
          <path data-mixed-mark d="M4 8h8" />
        </svg>
      </CheckboxPrimitive.Indicator>
      {children}
    </CheckboxPrimitive.Root>
  );
}
