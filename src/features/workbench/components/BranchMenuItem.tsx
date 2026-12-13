import type { ComponentPropsWithRef, ReactNode } from 'react';
import { Icon, RotatingChevron } from '../../../ui/controls';
import { Badge } from '../../../ui/shadcn/badge';
import { Button } from '../../../ui/shadcn/button';
import { treeIndentPx } from './changesPanelTree';

interface BranchMenuItemProps extends Pick<ComponentPropsWithRef<'button'>,
  'aria-label' | 'aria-current' | 'aria-expanded' | 'aria-pressed' | 'aria-haspopup' | 'className' | 'disabled' | 'onClick' | 'title' | 'ref'
> {
  label: string;
  depth?: number;
  expanded?: boolean;
  badge?: string;
  children?: ReactNode;
}

export function BranchMenuItem({ label, depth = 0, expanded, badge, children, className, title = label, ...buttonProps }: BranchMenuItemProps) {
  const isFolder = expanded !== undefined;
  return (
    <Button
      {...buttonProps}
      className={className ? `branch-item ${className}` : 'branch-item'}
      style={{ paddingInlineStart: treeIndentPx(depth) }}
      title={title}
      aria-expanded={expanded ?? buttonProps['aria-expanded']}
    >
      <span className="branch-menu-label min-width-zero branch-item-main">
        {isFolder && <RotatingChevron open={expanded} />}
        <Icon name={isFolder ? 'folder' : 'branch'} className="branch-menu-kind-icon" />
        <span className="row min-width-zero branch-menu-caption">
          <span className="mono truncate branch-menu-name">{label}</span>
          {badge && <Badge className="branch-tag">{badge}</Badge>}
        </span>
      </span>
      {children}
    </Button>
  );
}
