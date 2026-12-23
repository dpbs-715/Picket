import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { CustomActionConfig } from '../../../../shared/custom-action-protocol';
import { useI18n } from '../../../i18n';
import { Icon, IconButton, RotatingChevron } from '../../../ui/controls';
import { Badge } from '../../../ui/shadcn/badge';
import { Button } from '../../../ui/shadcn/button';
import { AnimatedCollapsibleContent, Collapsible, CollapsibleTrigger } from '../../../ui/shadcn/collapsible';
import { Textarea } from '../../../ui/shadcn/textarea';
import type { Worktree } from '../state/workbench';
import type { WorkbenchDispatch } from '../types';

interface Props {
  worktree: Worktree | undefined;
  viewKey: string;
  promptText: string;
  promptLocked: boolean;
  showPromptBox: boolean;
  promptPanelId: string;
  activeCustomAction: CustomActionConfig | undefined;
  inert?: boolean;
  stripRef: RefObject<HTMLDivElement | null>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onClosePrompt: () => void;
  onEditAction: (action: CustomActionConfig) => void;
  onSelectAction(actionId: string | null): void;
  dispatch: WorkbenchDispatch;
}

export function ActionContextStrip({
  worktree,
  viewKey,
  promptText,
  promptLocked,
  showPromptBox,
  promptPanelId,
  activeCustomAction,
  inert = false,
  stripRef,
  textareaRef,
  onClosePrompt,
  onEditAction,
  onSelectAction,
  dispatch,
}: Props) {
  const { t } = useI18n();
  const [actionPreviewOpen, setActionPreviewOpen] = useState(false);
  const prevViewKeyRef = useRef(viewKey);
  const prevActionIdRef = useRef(activeCustomAction?.id);

  useLayoutEffect(() => {
    if (prevViewKeyRef.current !== viewKey) {
      prevViewKeyRef.current = viewKey;
      setActionPreviewOpen(false);
    }
  }, [viewKey]);

  useLayoutEffect(() => {
    if (prevActionIdRef.current !== activeCustomAction?.id) {
      prevActionIdRef.current = activeCustomAction?.id;
      setActionPreviewOpen(false);
    }
  }, [activeCustomAction?.id]);

  return (
    <div className="action-context-strip" ref={stripRef} inert={inert}>
      {activeCustomAction && (
        <Collapsible key={activeCustomAction.id} open={actionPreviewOpen} onOpenChange={setActionPreviewOpen}>
          <div className="action-context-bar">
            <CollapsibleTrigger
              className={`action-context-pill min-width-zero ${actionPreviewOpen ? 'is-open' : ''}`}
              aria-label={actionPreviewOpen ? t.actions.collapseActionPreview(activeCustomAction.label) : t.actions.expandActionPreview(activeCustomAction.label)}
            >
              <Icon name="sparkles" className="accent" />
              <span className="action-context-name truncate">{activeCustomAction.label}</span>
              <span className="action-context-summary muted truncate">{activeCustomAction.prompt.replace(/\s+/g, ' ')}</span>
              <RotatingChevron open={actionPreviewOpen} direction="down-up" className="action-context-chevron" />
            </CollapsibleTrigger>
          </div>

          <AnimatedCollapsibleContent>
            <div className="action-context-drawer">
              <div className="action-context-drawer-head">
                <div className="custom-action-preview-meta">
                  <Badge className="action-meta-badge is-accent">{t.actions.customActionBadge}</Badge>
                </div>
                <div className="custom-action-preview-actions">
                  <Button
                    className="secondary compact"
                    onClick={() => onEditAction(activeCustomAction)}
                  >
                    <Icon name="pencil" />
                    {t.actions.previewEditAction}
                  </Button>
                  {worktree && (
                    <Button
                      className="secondary compact"
                      onClick={() => onSelectAction(null)}
                    >
                      {t.actions.switchBackCPush}
                    </Button>
                  )}
                </div>
              </div>
              <pre className="custom-action-prompt-preview mono scroll-area">{activeCustomAction.prompt}</pre>
            </div>
          </AnimatedCollapsibleContent>
        </Collapsible>
      )}

      <Collapsible key={`prompt:${viewKey}`} open={showPromptBox}>
        <AnimatedCollapsibleContent id={promptPanelId}>
          <div className={`prompt-box-wrap ${activeCustomAction ? 'has-action-above' : ''}`}>
            <div className="prompt-box" data-field-focus="frame">
              <Textarea
                ref={textareaRef}
                className="prompt-textarea"
                data-field-focus="inner"
                aria-label={t.commit.promptLabel}
                rows={2}
                value={promptText}
                readOnly={promptLocked}
                onChange={(event) => dispatch({ type: 'prompt', worktreeId: worktree?.worktreeId ?? null, text: event.target.value })}
                placeholder={t.commit.promptPlaceholder}
                spellCheck={false}
              />
              <IconButton
                icon="close"
                disabled={promptLocked}
                label={promptText ? t.commit.clearPromptLabel : t.commit.hidePromptLabel}
                onClick={() => {
                  if (promptText) {
                    dispatch({ type: 'clearPrompt', worktreeId: worktree?.worktreeId ?? null });
                  }
                  onClosePrompt();
                }}
              />
            </div>
          </div>
        </AnimatedCollapsibleContent>
      </Collapsible>
    </div>
  );
}
