// Adapted from shadcn/ui's Base UI Select (MIT; see ../LICENSE.md).
import { CSPProvider } from '@base-ui/react/csp-provider';
import { Select as SelectPrimitive } from '@base-ui/react/select';
import { useContext } from 'react';
import { Icon } from '../../controls';
import { OverlayPortalContext } from '../../overlayPortal';
import '../shared/field-focus.css';
import './select.css';

export const Select = SelectPrimitive.Root;
export const SelectGroup = SelectPrimitive.Group;

export function SelectTrigger({ children, ...props }: SelectPrimitive.Trigger.Props) {
  return (
    <SelectPrimitive.Trigger type="button" data-slot="select-trigger" {...props}>
      <SelectPrimitive.Value data-slot="select-value">{children}</SelectPrimitive.Value>
      <SelectPrimitive.Icon><Icon name="down" /></SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

export function SelectContent({
  container,
  children,
  ...props
}: SelectPrimitive.Popup.Props & Pick<SelectPrimitive.Portal.Props, 'container'>) {
  const sheet = useContext(OverlayPortalContext);
  return (
    <CSPProvider disableStyleElements>
      <SelectPrimitive.Portal container={container === undefined ? sheet ?? undefined : container}>
        <SelectPrimitive.Positioner data-slot="select-positioner" align="start" sideOffset={5} alignItemWithTrigger={false}>
          <SelectPrimitive.Popup data-slot="select-content" data-overlay-popup="" {...props}>
            <SelectPrimitive.List data-slot="select-list">{children}</SelectPrimitive.List>
          </SelectPrimitive.Popup>
        </SelectPrimitive.Positioner>
      </SelectPrimitive.Portal>
    </CSPProvider>
  );
}

export function SelectItem({ children, ...props }: SelectPrimitive.Item.Props) {
  return (
    <SelectPrimitive.Item data-slot="select-item" {...props}>
      <SelectPrimitive.ItemText data-slot="select-item-text">{children}</SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator><Icon name="check" /></SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
}

export function SelectLabel(props: SelectPrimitive.GroupLabel.Props) {
  return <SelectPrimitive.GroupLabel data-slot="select-label" {...props} />;
}
