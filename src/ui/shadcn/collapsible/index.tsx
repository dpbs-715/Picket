// Adapted from shadcn/ui's Base UI Collapsible (MIT; see ../LICENSE.md).
import { Collapsible as CollapsiblePrimitive } from '@base-ui/react/collapsible';
import { useInstantMotion } from '../../useInstantMotion';
import './collapsible.css';

export function Collapsible(props: CollapsiblePrimitive.Root.Props) {
  return <CollapsiblePrimitive.Root data-slot="collapsible" {...props} />;
}

export function CollapsibleTrigger(props: CollapsiblePrimitive.Trigger.Props) {
  return <CollapsiblePrimitive.Trigger data-slot="collapsible-trigger" {...props} />;
}

export function CollapsibleContent(props: CollapsiblePrimitive.Panel.Props) {
  return <CollapsiblePrimitive.Panel data-slot="collapsible-content" {...props} />;
}

export function AnimatedCollapsibleContent({ className = '', ...props }: Omit<CollapsiblePrimitive.Panel.Props, 'className' | 'render'> & { className?: string }) {
  const instant = useInstantMotion();
  return (
    <CollapsibleContent
      className={`motion-collapse ${className}`.trim()}
      data-motion-mode={instant ? 'instant' : 'animated'}
      render={(elementProps, { open }) => <div {...elementProps} inert={!open} />}
      {...props}
    />
  );
}
