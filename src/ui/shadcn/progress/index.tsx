// Adapted from shadcn/ui's Base UI Progress (MIT; see ../LICENSE.md).
import { Progress as ProgressPrimitive } from '@base-ui/react/progress';
import './progress.css';

export function Progress(props: Omit<ProgressPrimitive.Root.Props, 'children'>) {
  return (
    <ProgressPrimitive.Root {...props} data-slot="progress">
      <ProgressPrimitive.Track data-slot="progress-track">
        <ProgressPrimitive.Indicator data-slot="progress-indicator" />
      </ProgressPrimitive.Track>
    </ProgressPrimitive.Root>
  );
}
