// Adapted from shadcn/ui's Base UI Toggle (MIT; see ../LICENSE.md).
import { Toggle as TogglePrimitive } from '@base-ui/react/toggle';

export function Toggle(props: TogglePrimitive.Props) {
  return <TogglePrimitive {...props} data-slot="toggle" />;
}
