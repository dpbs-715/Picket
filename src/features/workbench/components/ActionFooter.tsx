import { useState, type ReactNode } from 'react';
import type { CustomActionConfig } from '../../../../shared/custom-action-protocol';
import { useI18n } from '../../../i18n';
import { Icon, RotatingChevron } from '../../../ui/controls';
import { Button } from '../../../ui/shadcn/button';
import { ButtonGroup } from '../../../ui/shadcn/button-group';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '../../../ui/shadcn/dropdown-menu';
import { Popover } from '../../../ui/shadcn/popover';
import { formatModelDisplayLabel } from '../../settings/modelProviders';
import type { ModelConfiguration, ProviderConnection } from '../../settings/modelProviders';
import { isPromptLocked, primaryAction } from '../state/workbench';
import type { Worktree } from '../state/workbench';
import { CustomActionMenuLabel } from './CustomActionMenuLabel';

interface Props {
  worktree?: Worktree;
  connections: ProviderConnection[];
  models: ModelConfiguration[];
  activeModelId: string | null;
  customActions: CustomActionConfig[];
  activeAction?: CustomActionConfig;
  busy: boolean;
  promptOpen: boolean;
  promptPanelId: string;
  hasPromptText: boolean;
  hasPromptAbove?: boolean;
  notice?: ReactNode;
  onTogglePrompt(): void;
  onConfigureModel(): void;
  onManageModels(): void;
  onSelectModel(id: string): void;
  onSelectAction(actionId: string | null): void;
  onNewAction(mode: 'manual' | 'create'): void;
  onManageActions(): void;
  onPrimary(): void;
}

export function ActionFooter(props: Props) {
  const { locale, t } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const [actionMenuOpen, setActionMenuOpen] = useState(false);
  const model = props.models.find((item) => item.id === props.activeModelId);
  const action = primaryAction(props.worktree, !!model, locale, props.activeAction);
  const worktree = props.worktree;
  const showSplitToggle = Boolean(model && worktree && !action.resume && !action.configureModel);
  const useCPushLayout = showSplitToggle
    ? !props.activeAction
    : worktree?.sessionStatus === 'running' && worktree.activeRun?.profile === 'cpush';
  const primaryIcon = action.configureModel
    ? 'settings'
    : action.resume
      ? worktree?.sessionStatus === 'pushFailed' || worktree?.sessionStatus === 'conflict'
        ? 'alert'
        : 'history'
      : props.activeAction
        ? 'sparkles'
        : 'upload';
  const activeDisplayLabel = model
    ? formatModelDisplayLabel(model, props.connections, props.models)
    : '';
  const thinkingLevel = props.activeAction?.thinkingLevel ?? model?.thinkingLevel;
  const thinkingLabel = thinkingLevel && t.modelForm.thinkingLevels[thinkingLevel];
  const modelTitle = thinkingLabel ? `${activeDisplayLabel} · ${t.modelForm.thinkingMeta(thinkingLabel)}` : activeDisplayLabel;

  return (
    <footer className={`action-footer ${props.hasPromptAbove ? 'has-prompt-above' : ''}`}>
      <div className="menu-anchor model-anchor">
        {!model ? (
          <Button className="add-model-button" onClick={props.onConfigureModel}>
            <Icon name="plus" /><span className="truncate">{t.footer.addModel}</span>
          </Button>
        ) : (
          <Popover open={menuOpen} onOpenChange={setMenuOpen} side="top" title={t.footer.selectModelTitle} className="model-menu"
            trigger={<Button className="context-button model-button" title={modelTitle}>
              <Icon name="cpu" />
              <span className="mono truncate">{activeDisplayLabel}</span>
              {thinkingLabel && <span className="muted small">· {thinkingLabel}</span>}
              <RotatingChevron open={menuOpen} direction="down-up" />
            </Button>}>
            {props.models.map((item) => {
              const conn = props.connections.find((entry) => entry.id === item.connectionId);
              const displayName = formatModelDisplayLabel(item, props.connections, props.models);
              const subSource = conn?.name ?? t.providers[item.provider];
              return (
                <Button
                  key={item.id}
                  aria-current={item.id === props.activeModelId || undefined}
                  aria-pressed={item.id === props.activeModelId}
                  onClick={() => {
                    props.onSelectModel(item.id);
                    setMenuOpen(false);
                  }}
                >
                  <span className="model-menu-label">
                    <span className="model-menu-name truncate" title={displayName}>{displayName}</span>
                    <span className="muted small truncate" title={`${subSource} · ${item.modelId}`}>
                      {subSource} · <span className="mono">{item.modelId}</span>
                    </span>
                  </span>
                  {item.id === props.activeModelId && <Icon name="check" className="picker-check" />}
                </Button>
              );
            })}
            <div className="menu-divider">
              <Button
                onClick={() => {
                  setMenuOpen(false);
                  props.onManageModels();
                }}
              >
                <Icon name="settings" />{t.footer.manageModelsMenuItem}
              </Button>
            </div>
          </Popover>
        )}
      </div>
      {props.notice}
      <div className="footer-right">
        {!isPromptLocked(worktree) && (
          <Button
            className={`prompt-footer-toggle ${props.promptOpen ? 'is-open' : ''} ${props.hasPromptText ? 'has-text' : ''}`}
            aria-expanded={props.promptOpen}
            aria-controls={props.promptOpen ? props.promptPanelId : undefined}
            aria-label={props.hasPromptText ? t.commit.promptActiveToggle : t.commit.promptToggle}
            tooltip={props.hasPromptText ? t.commit.promptActiveTooltip : t.commit.promptTooltip}
            onClick={props.onTogglePrompt}
          >
            <Icon name="promptNote" />
            {props.hasPromptText && <span className="prompt-dot prompt-footer-dot" aria-hidden="true" />}
          </Button>
        )}
        <div className="menu-anchor action-anchor">
          <DropdownMenu modal={false} open={actionMenuOpen && showSplitToggle} onOpenChange={setActionMenuOpen}>
            <ButtonGroup className={`primary-button-group ${useCPushLayout ? 'is-cpush' : ''} ${action.disabled && worktree?.readError ? 'is-worktree-blocked' : ''} ${action.resume ? `resume-button-group resume-${worktree?.sessionStatus ?? 'running'}` : ''}`}>
              <Button
                className="primary action-split-main"
                disabled={action.disabled || (props.busy && !action.resume && !action.configureModel)}
                title={action.label}
                onClick={action.configureModel ? props.onConfigureModel : props.onPrimary}
              >
                <Icon name={primaryIcon} />
                <span className="truncate">{action.label}</span>
              </Button>
              {showSplitToggle && (
                <DropdownMenuTrigger
                  render={<Button className="primary action-split-toggle" />}
                  data-popover-trigger
                  aria-label={t.footer.switchActionAriaLabel}
                  disabled={props.busy}
                >
                  <RotatingChevron open={actionMenuOpen} direction="down-up" />
                </DropdownMenuTrigger>
              )}
            </ButtonGroup>
              <DropdownMenuContent className="popover action-switcher-menu" aria-label={t.footer.switchActionTitle}>
                <DropdownMenuItem className="action-picker-choice" aria-current={!props.activeAction || undefined} onClick={() => props.onSelectAction(null)}>
                  <span className="model-menu-label">
                    <span className="model-menu-name truncate">{t.primaryActions.cPush}</span>
                    <span className="muted small truncate">{t.footer.defaultCPushSubtitle}</span>
                  </span>
                  {!props.activeAction && <Icon name="check" className="action-picker-check" />}
                </DropdownMenuItem>
                {props.customActions.map((item) => (
                  <DropdownMenuItem key={item.id} className="action-picker-choice" aria-current={props.activeAction?.id === item.id || undefined} onClick={() => props.onSelectAction(item.id)}>
                    <CustomActionMenuLabel action={item} />
                    {props.activeAction?.id === item.id && <Icon name="check" className="action-picker-check" />}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => props.onNewAction('create')}>
                  <Icon name="sparkles" />{t.footer.createWithPiMenuItem}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => props.onNewAction('manual')}>
                  <Icon name="plus" />{t.footer.newActionMenuItem}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={props.onManageActions}>
                  <Icon name="settings" />{t.footer.manageActionsMenuItem}
                </DropdownMenuItem>
              </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </footer>
  );
}
