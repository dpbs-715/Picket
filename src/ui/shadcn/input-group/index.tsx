// Adapted from shadcn/ui's Base UI Input Group (MIT; see ../LICENSE.md).
import type { ComponentProps } from 'react';
import { Button } from '../button';
import { Input } from '../input';
import './input-group.css';

export function InputGroup(props: ComponentProps<'div'>) {
  return <div role="group" data-slot="input-group" {...props} />;
}

export function InputGroupAddon({ align = 'inline-start', ...props }: ComponentProps<'div'> & {
  align?: 'inline-start' | 'inline-end';
}) {
  return (
    <div
      data-slot="input-group-addon"
      data-align={align}
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest('button')) return;
        event.currentTarget.parentElement?.querySelector('input')?.focus();
      }}
      {...props}
    />
  );
}

export function InputGroupInput(props: ComponentProps<typeof Input>) {
  return <Input data-slot="input-group-control" {...props} />;
}

export function InputGroupButton(props: ComponentProps<typeof Button>) {
  return <Button data-slot="input-group-button" {...props} />;
}
