// Adapted from shadcn/ui's Spinner (MIT; see ../LICENSE.md).
import { Icon, type IconName } from '../../icon';
import './spinner.css';

export function Spinner({ icon = 'loader', className }: { icon?: IconName; className?: string }) {
  return <Icon name={icon} className={className} data-slot="spinner" />;
}
