// Adapted from shadcn/ui's Base UI Button (MIT; see ../LICENSE.md).
import { Button as ButtonPrimitive } from '@base-ui/react/button';

export function Button({ type = 'button', ...props }: ButtonPrimitive.Props) {
  return <ButtonPrimitive type={type} data-slot="button" {...props} />;
}
