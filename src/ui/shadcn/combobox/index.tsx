// Adapted from shadcn/ui's Base UI Combobox: https://ui.shadcn.com/docs/components/base/combobox
// Upstream license: ../LICENSE.md
import { Combobox as ComboboxPrimitive } from '@base-ui/react/combobox';
import { useContext, type ReactNode } from 'react';
import { Icon } from '../../controls';
import { OverlayPortalContext } from '../../overlayPortal';
import '../shared/field-focus.css';
import './combobox.css';

export const Combobox = ComboboxPrimitive.Root;

export function ComboboxInput({
  triggerLabel,
  triggerLeading,
  ...props
}: ComboboxPrimitive.Input.Props & { triggerLabel?: string; triggerLeading?: ReactNode }) {
  return (
    <ComboboxPrimitive.InputGroup data-slot="combobox-input-group">
      <ComboboxPrimitive.Input data-slot="combobox-input" {...props} />
      {triggerLabel && (
        <ComboboxPrimitive.Trigger
          type="button"
          data-slot="combobox-trigger"
          data-has-leading={triggerLeading != null || undefined}
          aria-label={triggerLabel}
        >
          {triggerLeading}
          <Icon name="down" />
        </ComboboxPrimitive.Trigger>
      )}
    </ComboboxPrimitive.InputGroup>
  );
}

export function ComboboxContent({
  container,
  ...props
}: ComboboxPrimitive.Popup.Props & Pick<ComboboxPrimitive.Portal.Props, 'container'>) {
  const sheet = useContext(OverlayPortalContext);
  return (
    <ComboboxPrimitive.Portal container={container === undefined ? sheet ?? undefined : container}>
      <ComboboxPrimitive.Positioner data-slot="combobox-positioner" side="bottom" sideOffset={5} align="start">
        <ComboboxPrimitive.Popup data-slot="combobox-content" data-overlay-popup="" {...props} />
      </ComboboxPrimitive.Positioner>
    </ComboboxPrimitive.Portal>
  );
}

export function ComboboxList(props: ComboboxPrimitive.List.Props) {
  return <ComboboxPrimitive.List data-slot="combobox-list" {...props} />;
}

export function ComboboxItem({ children, ...props }: ComboboxPrimitive.Item.Props) {
  return (
    <ComboboxPrimitive.Item data-slot="combobox-item" {...props}>
      <div className="combobox-item-label">{children}</div>
      <ComboboxPrimitive.ItemIndicator>
        <Icon name="check" />
      </ComboboxPrimitive.ItemIndicator>
    </ComboboxPrimitive.Item>
  );
}

export function ComboboxEmpty(props: ComboboxPrimitive.Empty.Props) {
  return <ComboboxPrimitive.Empty data-slot="combobox-empty" {...props} />;
}
