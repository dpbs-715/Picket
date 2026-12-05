// Adapted from shadcn/ui's Base UI Switch (MIT; see ../LICENSE.md).
import { Switch as SwitchPrimitive } from '@base-ui/react/switch';
import './switch.css';

export function Switch(props: SwitchPrimitive.Root.Props) {
  return (
    <SwitchPrimitive.Root data-slot="switch" {...props}>
      <SwitchPrimitive.Thumb data-slot="switch-thumb" />
    </SwitchPrimitive.Root>
  );
}
