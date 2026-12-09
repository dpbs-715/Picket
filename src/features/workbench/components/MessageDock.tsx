import { useEffect, useRef, useState } from 'react';
import type { MessageTone, MessageUserResponse } from '../../../../shared/message-user-protocol';
import { useI18n } from '../../../i18n';
import { Icon, IconButton, type IconName } from '../../../ui/controls';
import { MOTION_DURATION, MOTION_EASE, MotionPresence, m, useInstantMotion } from '../../../ui/motion';
import { Badge } from '../../../ui/shadcn/badge';
import { Button } from '../../../ui/shadcn/button';
import { Spinner } from '../../../ui/shadcn/spinner';
import { Input } from '../../../ui/shadcn/input';
import { Progress } from '../../../ui/shadcn/progress';
import type { RemoteBindingPanel } from '../hooks/useRemoteBinding';
import { orderedMessages } from '../state/workbench';
import type { Message, Worktree } from '../state/workbench';
import { MessageDockBody } from './MessageDockBody';
import { MessageDockQuestionnaire } from './MessageDockQuestionnaire';
import { MessageDockSheet, type MessageDockResizeControls } from './MessageDockSheet';
import { RemoteBindingForm } from './RemoteBindingForm';

interface Props extends MessageDockResizeControls {
  worktree: Worktree;
  busy: boolean;
  editorShort: string;
  remoteBinding?: RemoteBindingPanel;
  focusRemoteAddress?: boolean;
  onExpanded(expanded: boolean): void;
  onDismiss?(message: Message): void;
  onReply(messageId: string, text: string): void;
  onRespond(
    message: Message,
    answer: {
      optionId?: string;
      text?: string;
      questionnaireResponse?: MessageUserResponse;
    },
  ): void | Promise<boolean | void>;
  onOpenFile(fileId: string): void;
  onOpenRepoPath(path: string, line?: number): void;
  onOpenActionLink?(url: string): void;
  openingActionLinkUrl?: string;
  onCancelCustomAction?(): void | boolean | Promise<boolean | void>;
  onFollowUpCustomAction?(message: Message, text: string): void | boolean | Promise<boolean | void>;
}

type PendingDockAction =
  | { kind: 'option'; optionId: string }
  | { kind: 'reply' }
  | { kind: 'cancelAction' }
  | null;

function resolveSheetTone(message: Message): MessageTone {
  if (message.card?.tone) return message.card.tone;
  switch (message.kind) {
    case 'done':
      return 'success';
    case 'conflict':
    case 'pushFailed':
    case 'error':
      return 'error';
    case 'question':
    case 'waitingManual':
    case 'resolved':
      return 'warning';
    default:
      return 'info';
  }
}

function resolveToneIcon(message: Message, tone: MessageTone): { icon: IconName; spin?: boolean } {
  if (message.kind === 'progress') return { icon: 'loader', spin: true };
  if (tone === 'success') return { icon: 'checkCircle' };
  if (tone === 'error') return { icon: 'xCircle' };
  if (tone === 'warning') return { icon: message.kind === 'question' ? 'messageSquare' : 'alertCircle' };
  return { icon: 'sparkles' };
}

export function MessageDock(props: Props) {
  const { t } = useI18n();
  const instant = useInstantMotion();
  const incomingForm = props.remoteBinding;
  const manualForm = incomingForm?.kind === 'bind' ? incomingForm : undefined;
  const [primary, ...secondary] = manualForm ? [] : orderedMessages(props.worktree.messages);
  const pushForm = incomingForm?.kind === 'push' && primary?.id === incomingForm.messageId ? incomingForm : undefined;
  const remoteForm = manualForm ?? pushForm;
  const keepLocal = pushForm && primary?.options?.find((option) => option.id === 'dismiss-session');
  const progress = primary?.progress;
  const text = primary ? (props.worktree.replies[primary.id] ?? '') : '';
  const questionnaire = primary?.questionnaire;
  const questions = questionnaire?.questions ?? [];
  const isQuestionnaire = questions.length > 0;
  const isSubmitCleanup = primary?.options?.some((option) => option.id === 'continue-submit-cleanup');
  const canReply = primary
    ? !isQuestionnaire && !isSubmitCleanup && !pushForm && (primary.kind === 'question' || primary.kind === 'conflict')
    : false;
  const activeRun = props.worktree.activeRun;
  const canFollowUpAction = primary
    ? !isQuestionnaire
      && activeRun?.profile === 'customAction'
      && Boolean(props.onFollowUpCustomAction)
      && (primary.kind === 'done' || (primary.kind === 'error' && !primary.options?.length))
    : false;
  const canDismiss = Boolean(
    primary
    && !isQuestionnaire
    && (primary.kind === 'done' || (primary.kind === 'error' && !primary.options?.length)),
  );

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingDockAction>(null);
  const submittingRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  const primaryId = primary?.id ?? '';
  const primaryKind = primary?.kind;
  const activePrimaryIdRef = useRef(primaryId);
  activePrimaryIdRef.current = primaryId;
  const activeTimeline = activeRun?.timeline ?? [];
  const lastTimelineStep = activeTimeline[activeTimeline.length - 1];

  useEffect(() => {
    setDetailsOpen(false);
    setPendingAction(null);
    submittingRef.current = false;
    stickToBottomRef.current = primaryKind === 'progress';
  }, [primaryId, primaryKind]);

  // Cancel interrupts the command that makes the workbench busy; only another dock submission blocks it.
  const cancelLocked = pendingAction !== null;
  const dockActionLocked = props.busy || cancelLocked;

  const dispatchDockAction = async (
    action: Exclude<PendingDockAction, null>,
    run: () => void | boolean | Promise<boolean | void>,
  ) => {
    if (submittingRef.current || (action.kind === 'cancelAction' ? cancelLocked : dockActionLocked)) return;
    const capturedId = primaryId;
    submittingRef.current = true;
    setPendingAction(action);
    let keepPending = false;
    try {
      const outcome = await run();
      if (activePrimaryIdRef.current !== capturedId) return;
      if (action.kind === 'cancelAction' && outcome === true) {
        keepPending = true;
      }
    } catch {
      keepPending = false;
    } finally {
      if (!keepPending && activePrimaryIdRef.current === capturedId) {
        submittingRef.current = false;
        setPendingAction(null);
      }
    }
  };

  useEffect(() => {
    if (!props.worktree.dockExpanded || primaryKind !== 'progress' || !stickToBottomRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [
    primaryId,
    primaryKind,
    props.worktree.dockExpanded,
    activeTimeline.length,
    lastTimelineStep?.label,
    lastTimelineStep?.state,
  ]);

  const dismissDone = () => {
    if (!primary) return;
    if (props.onDismiss) {
      props.onDismiss(primary);
    } else {
      props.onExpanded(false);
    }
  };

  const firstQuestion = questions[0];
  const effectiveLinks = primary?.links ?? questionnaire?.context?.links;
  const displayTitle = primary
    ? (primary.card?.title || primary.title || firstQuestion?.header || t.messageLabels[primary.kind])
    : t.remoteBinding.title;
  const displaySubtitle = primary
    ? (primary.card?.subtitle || primary.scope || questionnaire?.context?.scope || t.messageLabels[primary.kind])
    : manualForm?.repositoryName ?? '';
  const hasCardBlocks = Boolean(primary?.card?.blocks && primary.card.blocks.length > 0);
  const sheetTone = primary ? resolveSheetTone(primary) : 'info';
  const toneIcon = primary ? resolveToneIcon(primary, sheetTone) : { icon: 'link' as IconName };
  const timeline = activeTimeline;
  const qaLog = activeRun?.qaLog ?? [];
  const hasTraceDetails = !isQuestionnaire && (timeline.length > 0 || qaLog.length > 0);
  const collapseTraceByDefault = Boolean(hasCardBlocks && primary?.kind !== 'progress');

  const isCancellableProgress = Boolean(
    primary
    && primary.kind === 'progress'
    && activeRun
    && props.onCancelCustomAction
    && !primary.id.startsWith('progress-push-')
    && !primary.id.startsWith('progress-submit-cleanup-')
    && !primary.id.includes('-step-'),
  );

  const hasBottomTray = Boolean(
    primary
    && (
      isQuestionnaire
      || Boolean(primary.options?.length)
      || primary.kind === 'waitingManual'
      || isCancellableProgress
      || canReply
      || canFollowUpAction
    ),
  );
  const formSecondary = manualForm
    ? { label: t.common.cancel, activate: () => props.onExpanded(false) }
    : primary && keepLocal ? {
      label: keepLocal.label,
      busy: pendingAction?.kind === 'option' && pendingAction.optionId === keepLocal.id,
      activate: () => void dispatchDockAction(
        { kind: 'option', optionId: keepLocal.id },
        () => props.onRespond(primary, { optionId: keepLocal.id }),
      ),
    } : undefined;

  return (
    <>
      <MotionPresence initial={false}>
        {primary && !props.worktree.dockExpanded && (
          <m.div
            key={`dock-collapsed:${props.worktree.worktreeId}`}
            className={`message-collapsed-wrap message-${primary.kind}`}
            initial={instant ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={instant ? undefined : { opacity: 0, transition: { duration: 0.08 } }}
            transition={instant ? { duration: 0 } : { duration: MOTION_DURATION.fast, ease: MOTION_EASE }}
          >
            <Button
              className={`message-collapsed message-${primary.kind}`}
              onClick={() => props.onExpanded(true)}
              aria-label={t.dock.expandMessage(displayTitle)}
            >
              <span className="status-dot" />
              <span className="message-status">{t.messageLabels[primary.kind]}</span>
              <span className="truncate">{displayTitle}{primary.scope ? ` · ${primary.scope}` : ''}</span>
              {!!secondary.length && <Badge className="dynamic-count">+{secondary.length}</Badge>}
              <Icon name="up" />
            </Button>
            {canDismiss && (
              <IconButton
                icon="close"
                className="message-collapsed-dismiss"
                label={t.dock.dismissDone}
                onClick={dismissDone}
              />
            )}
          </m.div>
        )}
      </MotionPresence>
      <MotionPresence initial={false}>
        {(manualForm || (primary && props.worktree.dockExpanded)) && (
          <MessageDockSheet
            key="dock-expanded"
            kind={primary?.kind ?? 'question'}
            title={displayTitle}
            subtitle={displaySubtitle}
            tone={sheetTone}
            icon={toneIcon.icon}
            spin={toneIcon.spin}
            fullHeight={props.fullHeight}
            resizing={props.resizing}
            dockHeightPx={props.dockHeightPx}
            onResizeStart={props.onResizeStart}
            onResizeDoubleClick={props.onResizeDoubleClick}
            onResizeKeyDown={props.onResizeKeyDown}
            onCollapse={() => props.onExpanded(false)}
            onDismiss={canDismiss ? dismissDone : undefined}
          >
              {progress && (
                <div className="d2-progress-pinned message-progress">
                  <div className="d2-progress-head">
                    <p className="d2-progress-label truncate" title={progress.label}>
                      {progress.label}
                    </p>
                    {progress.total > 0 && (
                      <span className="d2-progress-step mono">{progress.completed}/{progress.total}</span>
                    )}
                  </div>
                  {progress.total > 0 && (
                    <Progress aria-label={t.dock.taskProgressLabel} max={progress.total} value={progress.completed} />
                  )}
                </div>
              )}

              {primary && <MessageDockBody
                primary={primary}
                secondary={secondary}
                scrollRef={scrollRef}
                editorShort={props.editorShort}
                hasCardBlocks={hasCardBlocks}
                isQuestionnaire={isQuestionnaire}
                currentQuestionText={firstQuestion?.question}
                effectiveLinks={effectiveLinks}
                timeline={timeline}
                qaLog={qaLog}
                hasTraceDetails={hasTraceDetails}
                collapseTraceByDefault={collapseTraceByDefault}
                detailsOpen={detailsOpen}
                onToggleDetails={() => setDetailsOpen((prev) => !prev)}
                onScrollStickChange={(atBottom) => { stickToBottomRef.current = atBottom; }}
                onOpenFile={props.onOpenFile}
                onOpenRepoPath={props.onOpenRepoPath}
                onOpenActionLink={props.onOpenActionLink}
                openingActionLinkUrl={props.openingActionLinkUrl}
              />}

              {remoteForm ? (
                <div className={`d2-bottom remote-binding-tray scroll-area ${manualForm ? 'is-local-form' : ''}`}>
                  <RemoteBindingForm key={remoteForm.id} panel={remoteForm} busy={dockActionLocked}
                    focusAddress={!!manualForm && props.focusRemoteAddress}
                    secondary={formSecondary}
                  />
                </div>
              ) : primary && hasBottomTray && (
                <div className="d2-bottom scroll-area">
                  {isQuestionnaire && questionnaire ? (
                    <MessageDockQuestionnaire
                      messageId={primary.id}
                      questionnaire={questionnaire}
                      questions={questions}
                      busy={props.busy}
                      onSubmit={(questionnaireResponse) => props.onRespond(primary, { questionnaireResponse })}
                    />
                  ) : (
                    <>
                      {primary.options && primary.options.length > 0 && (
                        <div className="d2-option-list">
                          {primary.options.map((option) => {
                            const isOptionLoading = pendingAction?.kind === 'option' && pendingAction.optionId === option.id;
                            return (
                              <Button
                                key={option.id}
                                data-option-id={option.id}
                                aria-busy={isOptionLoading || undefined}
                                className={`d2-action-btn ${option.recommended ? 'is-primary' : ''} ${isOptionLoading ? 'is-loading' : ''}`}
                                disabled={dockActionLocked}
                                onClick={() => void dispatchDockAction(
                                  { kind: 'option', optionId: option.id },
                                  () => props.onRespond(primary, { optionId: option.id }),
                                )}
                              >
                                <span className="d2-opt-copy">
                                  <span className="d2-opt-label">{option.label}</span>
                                  {option.description && <span className="d2-opt-desc">{option.description}</span>}
                                </span>
                                {isOptionLoading && (
                                  <span className="d2-opt-spinner" aria-hidden="true">
                                    <Spinner />
                                  </span>
                                )}
                              </Button>
                            );
                          })}
                        </div>
                      )}

                      {primary.kind === 'waitingManual' && (
                        <Button
                          className="d2-action-btn is-primary d2-centered-btn"
                          disabled={!primary.files?.length}
                          onClick={() => { const file = primary.files?.[0]; if (file) props.onOpenFile(file.id); }}
                        >
                          <Icon name="external" />
                          <span>{t.dock.openConflictInEditor(props.editorShort)}</span>
                        </Button>
                      )}

                      {isCancellableProgress && (
                        <Button
                          className={`d2-action-btn d2-centered-btn d2-cancel-btn ${pendingAction?.kind === 'cancelAction' ? 'is-loading' : ''}`}
                          aria-busy={pendingAction?.kind === 'cancelAction' || undefined}
                          disabled={cancelLocked}
                          onClick={() => void dispatchDockAction(
                            { kind: 'cancelAction' },
                            () => props.onCancelCustomAction?.(),
                          )}
                        >
                          {pendingAction?.kind === 'cancelAction' && (
                            <Spinner className="d2-btn-spinner" />
                          )}
                          <span>{t.dock.cancelAction}</span>
                        </Button>
                      )}

                      {(canReply || canFollowUpAction) && (
                        <form
                          className="d2-composer"
                          onSubmit={(event) => {
                            event.preventDefault();
                            if (!text.trim() || dockActionLocked) return;
                            const trimmed = text.trim();
                            void dispatchDockAction({ kind: 'reply' }, () => (
                              canFollowUpAction
                                ? props.onFollowUpCustomAction?.(primary, trimmed)
                                : props.onRespond(primary, { text: trimmed })
                            ));
                          }}
                        >
                          <Input
                            aria-label={t.dock.replyLabel}
                            value={text}
                            disabled={dockActionLocked}
                            onChange={(event) => props.onReply(primary.id, event.target.value)}
                            placeholder={
                              canFollowUpAction
                                ? t.dock.followUpActionPlaceholder
                                : primary.kind === 'conflict'
                                  ? t.dock.conflictReplyPlaceholder
                                  : t.dock.questionReplyPlaceholder
                            }
                          />
                          <Button
                            type="submit"
                            className="d2-send-btn"
                            aria-label={t.dock.sendReply}
                            aria-busy={pendingAction?.kind === 'reply' || undefined}
                            tooltip={t.dock.sendReply}
                            disabled={!text.trim() || dockActionLocked}
                          >
                            {pendingAction?.kind === 'reply' ? <Spinner /> : <Icon name="sendUp" />}
                          </Button>
                        </form>
                      )}
                    </>
                  )}
                </div>
              )}
          </MessageDockSheet>
        )}
      </MotionPresence>
    </>
  );
}
