// Adapted from shadcn/ui's Base UI Button (MIT; see ../LICENSE.md).
import { Button as ButtonPrimitive } from '@base-ui/react/button';
import { ButtonTooltip } from '../tooltip';

export function Button({ type = 'button', tooltip, ...props }: ButtonPrimitive.Props & { tooltip?: string }) {
  const button = <ButtonPrimitive type={type} data-slot="button" {...props} />;
  return tooltip ? <ButtonTooltip text={tooltip} disabled={props.disabled}>{button}</ButtonTooltip> : button;
}
