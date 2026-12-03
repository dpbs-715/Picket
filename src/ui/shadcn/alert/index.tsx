// Adapted from shadcn/ui's Base UI Alert (MIT; see ../LICENSE.md).
import { useRender } from '@base-ui/react/use-render';
import './alert.css';

export function Alert({ render, ...props }: useRender.ComponentProps<'div'>) {
  return useRender({ defaultTagName: 'div', render, props: { role: 'alert', 'data-slot': 'alert', ...props } });
}
