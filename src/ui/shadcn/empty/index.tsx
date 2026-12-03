// Adapted from shadcn/ui's Base UI Empty (MIT; see ../LICENSE.md).
import { useRender } from '@base-ui/react/use-render';
import type { ComponentProps } from 'react';
import './empty.css';

export function Empty(props: ComponentProps<'div'>) {
  return <div {...props} data-slot="empty" />;
}

export function EmptyHeader(props: ComponentProps<'div'>) {
  return <div {...props} data-slot="empty-header" />;
}

export function EmptyMedia(props: ComponentProps<'span'>) {
  return <span aria-hidden="true" {...props} data-slot="empty-icon" />;
}

export function EmptyTitle({ render, ...props }: useRender.ComponentProps<'p'>) {
  return useRender({ defaultTagName: 'p', render, props: { ...props, 'data-slot': 'empty-title' } });
}

export function EmptyDescription({ render, ...props }: useRender.ComponentProps<'p'>) {
  return useRender({ defaultTagName: 'p', render, props: { ...props, 'data-slot': 'empty-description' } });
}
