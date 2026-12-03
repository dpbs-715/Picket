// Adapted from shadcn/ui's Base UI Toggle Group (MIT; see ../LICENSE.md).
import { Toggle } from '@base-ui/react/toggle';
import { ToggleGroup as ToggleGroupPrimitive } from '@base-ui/react/toggle-group';

export function ToggleGroup<Value extends string>({
  value, onValueChange, ...props
}: Omit<ToggleGroupPrimitive.Props<Value>, 'value' | 'defaultValue' | 'onValueChange' | 'multiple'> & {
  value: Value;
  onValueChange(value: Value): void;
}) {
  return (
    <ToggleGroupPrimitive<Value> data-slot="toggle-group" value={[value]} onValueChange={([next]) => {
      // A setting or a view must always have exactly one value.
      if (next !== undefined) onValueChange(next);
    }} {...props} />
  );
}

export function ToggleGroupItem(props: Toggle.Props) {
  return <Toggle type="button" data-slot="toggle-group-item" {...props} />;
}
