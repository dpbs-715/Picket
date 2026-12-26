// Adapted from shadcn/ui's Base UI Toggle Group (MIT; see ../LICENSE.md).
import { Toggle } from '@base-ui/react/toggle';
import { ToggleGroup as ToggleGroupPrimitive } from '@base-ui/react/toggle-group';
import { SlidingIndicator } from '../shared/SlidingIndicator';
import './toggle-group.css';

export function ToggleGroup<Value extends string>({
  value, onValueChange, sliding, children, ...props
}: Omit<ToggleGroupPrimitive.Props<Value>, 'value' | 'defaultValue' | 'onValueChange' | 'multiple'> & {
  value: Value;
  sliding?: boolean;
  onValueChange(value: Value): void;
}) {
  return (
    <ToggleGroupPrimitive<Value> data-slot="toggle-group" value={[value]} onValueChange={([next]) => {
      // A setting or a view must always have exactly one value.
      if (next !== undefined) onValueChange(next);
    }} data-sliding={sliding || undefined} {...props}>
      {sliding && <SlidingIndicator slot="toggle-group-indicator" value={value} target='[aria-pressed="true"]' />}
      {children}
    </ToggleGroupPrimitive>
  );
}

export function ToggleGroupItem(props: Toggle.Props) {
  return <Toggle type="button" data-slot="toggle-group-item" {...props} />;
}
