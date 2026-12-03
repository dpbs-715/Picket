// Adapted from shadcn/ui's Field (MIT; see ../LICENSE.md).
import type { ComponentProps } from 'react';
import './field.css';

export function Field({ className = '', ...props }: ComponentProps<'div'>) {
  return <div role="group" data-slot="field" className={`form-field ${className}`.trim()} {...props} />;
}

export function FieldLabel(props: ComponentProps<'label'>) {
  return <label data-slot="field-label" {...props} />;
}

export function FieldSet(props: ComponentProps<'fieldset'>) {
  return <fieldset data-slot="field-set" {...props} />;
}

export function FieldLegend(props: ComponentProps<'legend'>) {
  return <legend data-slot="field-legend" {...props} />;
}
