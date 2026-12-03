// Adapted from shadcn/ui's Base UI Radio Group (MIT; see ../LICENSE.md).
import { Radio } from '@base-ui/react/radio';
import { RadioGroup as RadioGroupPrimitive } from '@base-ui/react/radio-group';
import { Button } from '../button';
import './radio-group.css';

export function RadioGroup<Value>(props: RadioGroupPrimitive.Props<Value>) {
  return <RadioGroupPrimitive<Value> {...props} data-slot="radio-group" />;
}

export function RadioGroupItem<Value>(props: Omit<Radio.Root.Props<Value>, 'render' | 'nativeButton'>) {
  return <Radio.Root<Value> {...props} nativeButton render={<Button />} data-slot="radio-group-item" />;
}

export function RadioGroupIndicator() {
  return (
    <span data-slot="radio-group-mark" aria-hidden="true">
      <Radio.Indicator data-slot="radio-group-indicator" />
    </span>
  );
}
