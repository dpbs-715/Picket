import { useEffect, useId, useRef, useState } from 'react';
import type { MessageTone, MessageUserResponse } from '../../../../shared/message-user-protocol';
import { useI18n } from '../../../i18n';
import { Icon, IconButton, type IconName } from '../../../ui/controls';
import { MOTION_DURATION, MOTION_EASE, MotionPresence, m, useInstantMotion } from '../../../ui/motion';
import { Badge } from '../../../ui/shadcn/badge';
import { Button } from '../../../ui/shadcn/button';
import { Progress } from '../../../ui/shadcn/progress';
import type { RemoteBindingPanel } from '../hooks/useRemoteBinding';
import { orderedMessages, reusablePrompt } from '../state/workbench';
import type { Message, Worktree } from '../state/workbench';
import { MessageDockBody } from './MessageDockBody';
import { MessageLinkContext, type MessageLinkRoute } from './MessageLink';
import { MessageDockQuestionnaire } from './MessageDockQuestionnaire';
import { MessageDockSessionActions, type PendingDockAction } from './MessageDockSessionActions';
import { MessageDockSheet, type MessageDockResizeControls } from './MessageDockSheet';
import { RemoteBindingActions, RemoteBindingForm } from './RemoteBindingForm';

interface Props extends MessageDockResizeControls {
  worktree: Worktree;
  busy: boolean;
  editorShort: string;
  remoteBinding?: RemoteBindingPanel;
  focusRemoteAddress?: boolean;
  onExpanded(expanded: boolean): void;
  onAssist?(message: Message): void;
  hasModel?: boolean;
  onDismiss?(message: Message): void;
  onReusePrompt?(runId: string): void;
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
  allowPreviewLinks?: boolean;
  onOpenActionLink?(url: string): void;
  openingActionLinkUrl?: string;
  onCancelCustomAction?(): void | boolean | Promise<boolean | void>;
  onFollowUpCustomAction?(message: Message, text: string): void | boolean | Promise<boolean | void>;
}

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
  const bindingFormId = useId();
  const keepLocal = pushForm && primary?.options?.find((option) => option.recoveryAction?.kind === 'dismissSession');
  const progress = primary?.progress;
  const text = primary ? (props.worktree.replies[primary.id] ?? '') : '';
  const questionnaire = primary?.questionnaire;
  const questions = questionnaire?.questions ?? [];
  const isQuestionnaire = questions.length > 0;
  const activeRun = props.worktree.activeRun;
  const canReply = Boolean(primary && !isQuestionnaire && !pushForm && (
    (primary.kind === 'question' && (activeRun?.activity?.kind !== 'needsDecision' || activeRun.activity.decision === 'chooseUpstream'))
    || (props.worktree.sessionStatus === 'conflict' && primary.kind === 'conflict' && primary.options?.length)
  ));
  const canFollowUpAction = primary
    ? !isQuestionnaire
      && (activeRun?.profile === 'customAction' || activeRun?.profile === 'assistance')
      && Boolean(props.onFollowUpCustomAction)
      && (primary.kind === 'done' || (primary.kind === 'error' && !primary.options?.length))
    : false;
  const canDismiss = Boolean(
    primary
    && !isQuestionnaire
    && (primary.kind === 'done' || primary.kind === 'stopped' || (primary.kind === 'error' && !primary.options?.length)),
  );

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingDockAction | null>(null);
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
    action: PendingDockAction,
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
  const linkRoute: MessageLinkRoute | undefined = props.onOpenActionLink
    ? activeRun && {
      published: [...activeRun.links, ...(effectiveLinks ?? []), ...(primary?.card?.links ?? [])],
      open: props.onOpenActionLink,
      openingUrl: props.openingActionLinkUrl,
    }
    : props.allowPreviewLinks ? 'preview' : undefined;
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
    && props.worktree.sessionStatus === 'running'
    && activeRun?.activity?.kind === 'running'
    && activeRun.activity.canCancel
    && props.onCancelCustomAction,
  );

  const hasBottomTray = Boolean(
    primary
    && (
      isQuestionnaire
      || Boolean(primary.options?.length)
      || Boolean(primary.assistance)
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

  function sessionActions(message: Message) {
    if (isQuestionnaire && questionnaire) {
      return <MessageDockQuestionnaire messageId={message.id} questionnaire={questionnaire}
        questions={questions} busy={props.busy}
        onSubmit={(questionnaireResponse) => props.onRespond(message, { questionnaireResponse })} />;
    }
    const reply = (canReply || canFollowUpAction) ? {
      text,
      placeholder: canFollowUpAction ? t.dock.followUpActionPlaceholder
        : message.kind === 'conflict' ? t.dock.conflictReplyPlaceholder : t.dock.questionReplyPlaceholder,
      onChange: (draft: string) => props.onReply(message.id, draft),
      onSend: (draft: string) => void dispatchDockAction({ kind: 'reply' }, () => (
        canFollowUpAction ? props.onFollowUpCustomAction?.(message, draft) : props.onRespond(message, { text: draft })
      )),
    } : undefined;
    if (message.assistance) {
      const options = [{ id: 'manual', label: t.dock.handleManually, recommended: false }];
      if (props.onAssist && !props.worktree.readError) {
        options.unshift({ id: 'assist', label: props.hasModel ? t.dock.letPicketHandle : t.primaryActions.configureModel, recommended: true });
      }
      return <MessageDockSessionActions message={{ ...message, options }} busy={dockActionLocked} pending={pendingAction}
        editorShort={props.editorShort} onOpenFile={props.onOpenFile}
        onChoose={(optionId) => void dispatchDockAction({ kind: 'option', optionId }, () => (
          optionId === 'assist' ? props.onAssist?.(message) : dismissDone()
        ))} />;
    }
    return <MessageDockSessionActions message={message} busy={dockActionLocked} pending={pendingAction}
      editorShort={props.editorShort} reply={reply} onOpenFile={props.onOpenFile}
      onChoose={(optionId) => void dispatchDockAction({ kind: 'option', optionId }, () => props.onRespond(message, { optionId }))}
      onCancelRun={isCancellableProgress
        ? () => void dispatchDockAction({ kind: 'cancelAction' }, () => props.onCancelCustomAction?.())
        : undefined}
    />;
  }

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
              {activeRun?.extraPrompt && <Icon name="promptNote" />}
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
            dockMaxHeightPx={props.dockMaxHeightPx}
            onResizeStart={props.onResizeStart}
            onResizeDoubleClick={props.onResizeDoubleClick}
            onResizeKeyDown={props.onResizeKeyDown}
            onCollapse={() => props.onExpanded(false)}
            collapseOnEscape={!dockActionLocked && (remoteForm?.phase === 'editing' || remoteForm?.phase === 'saved')}
            onDismiss={canDismiss ? dismissDone : undefined}
            actionLayout={remoteForm ? 'row' : 'stack'}
            actions={remoteForm
              ? <RemoteBindingActions formId={bindingFormId} panel={remoteForm} busy={dockActionLocked} secondary={formSecondary} />
              : primary && hasBottomTray ? sessionActions(primary) : undefined}
            content={(
              <MessageLinkContext.Provider value={linkRoute}>
                {progress && (
                  <div className="d2-progress-pinned message-progress">
                    <div className="d2-progress-head">
                      <p className="d2-progress-label truncate" title={progress.label}>{progress.label}</p>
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
                  run={activeRun}
                  onReusePrompt={reusablePrompt(props.worktree) ? props.onReusePrompt : undefined}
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
                />}
                {remoteForm && <RemoteBindingForm key={remoteForm.id} formId={bindingFormId} panel={remoteForm}
                  busy={dockActionLocked} focusAddress={!!manualForm && props.focusRemoteAddress} />}
              </MessageLinkContext.Provider>
            )}
          />
        )}
      </MotionPresence>
    </>
  );
}
