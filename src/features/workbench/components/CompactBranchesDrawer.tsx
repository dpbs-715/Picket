import { useI18n } from '../../../i18n';
import { MOTION_DURATION, MOTION_EASE, m, useInstantMotion } from '../../../ui/motion';
import { branchPickerFocusEvents } from './branchPickerFocus';
import { BranchPickerContent } from './BranchPickerContent';
import type { ComponentProps } from 'react';

export function CompactBranchesDrawer({ id, ...props }: Omit<ComponentProps<typeof BranchPickerContent>, 'compact'> & { id: string }) {
  const { t } = useI18n();
  const instant = useInstantMotion();
  return <m.div {...branchPickerFocusEvents} id={id} className="compact-drawer compact-branches-drawer" role="region"
    aria-label={t.header.branchesTitle} initial={instant ? false : { opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }}
    transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE }}>
    <BranchPickerContent {...props} compact />
  </m.div>;
}
