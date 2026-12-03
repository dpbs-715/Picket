import { useI18n } from '../../../i18n';
import { IconButton } from '../../../ui/controls';
import { Toggle } from '../../../ui/shadcn/toggle';

export function WindowPinButton({ pinned, disabled, onPin }: {
  pinned: boolean;
  disabled: boolean;
  onPin(): void;
}) {
  const { t } = useI18n();
  return (
    <Toggle pressed={pinned} disabled={disabled} onPressedChange={onPin} render={
      <IconButton icon="pin" className="pin-button" label={pinned ? t.header.unpinWindow : t.header.pinWindow}
        onMouseDown={(event) => event.preventDefault()} />
    } />
  );
}
