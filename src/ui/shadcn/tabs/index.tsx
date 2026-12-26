// Adapted from shadcn/ui's Base UI Tabs (MIT; see ../LICENSE.md).
import { Tabs as TabsPrimitive } from '@base-ui/react/tabs';
import { SlidingIndicator } from '../shared/SlidingIndicator';
import './tabs.css';

export function Tabs(props: TabsPrimitive.Root.Props) {
  return <TabsPrimitive.Root data-slot="tabs" {...props} />;
}

export function TabsList(props: TabsPrimitive.List.Props) {
  return <TabsPrimitive.List data-slot="tabs-list" {...props} />;
}

export function TabsTrigger(props: TabsPrimitive.Tab.Props) {
  return <TabsPrimitive.Tab data-slot="tabs-trigger" {...props} />;
}

export function TabsIndicator({ value, className, target = '[aria-selected="true"]' }: {
  value: string | null;
  className?: string;
  target?: string;
}) {
  return <SlidingIndicator slot="tabs-indicator" value={value} className={className} target={target} />;
}

export function TabsContent(props: TabsPrimitive.Panel.Props) {
  return <TabsPrimitive.Panel data-slot="tabs-content" {...props} />;
}
