import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Icon, RotatingChevron } from '../../../ui/controls';
import { treeIndentPx } from './changesPanelTree';

interface BranchMenuItemProps extends Pick<ButtonHTMLAttributes<HTMLButtonElement>,
  'aria-label' | 'aria-pressed' | 'className' | 'disabled' | 'onClick' | 'title'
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
    <button
      {...buttonProps}
      type="button"
      className={className ? `branch-item ${className}` : 'branch-item'}
      style={{ paddingInlineStart: treeIndentPx(depth) }}
      title={title}
      aria-expanded={expanded}
    >
      <span className="branch-menu-label min-width-zero branch-item-main">
        {isFolder && <RotatingChevron open={expanded} />}
        <Icon name={isFolder ? 'folder' : 'branch'} className="branch-menu-kind-icon" />
        <span className="row min-width-zero branch-menu-caption">
          <span className="mono truncate branch-menu-name">{label}</span>
          {badge && <span className="branch-tag">{badge}</span>}
        </span>
      </span>
      {children}
    </button>
  );
}
