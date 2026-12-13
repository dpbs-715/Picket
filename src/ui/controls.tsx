import { useId, type ComponentPropsWithRef, type MouseEvent as ReactMouseEvent } from 'react';
import { Icon, type IconName } from './icon';
import { Button } from './shadcn/button';
import { Spinner } from './shadcn/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from './shadcn/tooltip';

export { Icon, type IconName } from './icon';
export function RotatingChevron({
  open,
  direction = 'right-down',
  className = '',
}: {
  open: boolean;
  direction?: 'right-down' | 'down-up';
  className?: string;
}) {
  return (
    <Icon
      name={direction === 'down-up' ? 'down' : 'right'}
      className={`chevron-rotator chevron-${direction} ${open ? 'is-open' : ''} ${className}`.trim()}
    />
  );
}
export function IconButton({
  icon, label, busy, disabled, className = '', title = label, ...props
}: ComponentPropsWithRef<'button'> & { icon: IconName; label: string; busy?: boolean }) {
  return (
    <Button {...props} disabled={disabled} tooltip={title}
      className={`icon-button ${className}`.trim()} aria-label={label} aria-busy={busy || props['aria-busy']}>
      {busy ? <Spinner icon={icon} /> : <Icon name={icon} />}
    </Button>
  );
}

export function HelpTip({
  text,
  label,
  align = 'center',
  placement = 'top',
}: {
  text: string;
  label?: string;
  align?: 'start' | 'center' | 'end';
  placement?: 'top' | 'bottom';
}) {
  const tipId = useId();
  return (
    <Tooltip>
      <TooltipTrigger
        render={(props, state) => <button {...props} type="button" aria-describedby={state.open ? tipId : undefined} />}
        className="help-tip"
        delay={100}
        data-help-tip
        aria-label={label ?? text}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <Icon name="help" />
      </TooltipTrigger>
      <TooltipContent id={tipId} role="tooltip" side={placement} align={align}>{text}</TooltipContent>
    </Tooltip>
  );
}

export function handleDragRegionDoubleClick(
  event: ReactMouseEvent<HTMLElement>,
  onDoubleClick?: () => void,
) {
  if (event.button !== 0 || event.detail !== 2) return;
  const target = event.target;
  if (!(target instanceof Element) || !target.hasAttribute('data-tauri-drag-region')) return;
  // Intercept before Tauri's document-level mousedown drag handler invokes
  // `plugin:window|internal_toggle_maximize`, allowing custom double-click actions on `main`.
  event.preventDefault();
  event.stopPropagation();
  event.nativeEvent.stopImmediatePropagation();
  onDoubleClick?.();
}
