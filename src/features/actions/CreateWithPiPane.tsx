import { useEffect, useImperativeHandle, useRef, useState, type RefObject } from 'react';
import {
  CUSTOM_ACTION_LIMITS,
  type GenerateCustomActionProgressEvent,
  type GenerateCustomActionReply,
} from '../../../shared/custom-action-protocol';
import type {
  MessageUserAnswer,
  MessageUserCard,
  MessageUserRequest,
  MessageUserResponse,
} from '../../../shared/message-user-protocol';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/controls';
import { Badge } from '../../ui/shadcn/badge';
import { Alert } from '../../ui/shadcn/alert';
import { Button } from '../../ui/shadcn/button';
import { Spinner } from '../../ui/shadcn/spinner';
import { Empty, EmptyDescription, EmptyMedia } from '../../ui/shadcn/empty';
import { FieldLabel } from '../../ui/shadcn/field';
import { Input } from '../../ui/shadcn/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../ui/shadcn/tabs';
import { Textarea } from '../../ui/shadcn/textarea';
import { MessageBlocks } from '../workbench/components/MessageBlocks';
import { QuestionnaireChoice, QuestionnaireChoices } from '../workbench/components/QuestionnaireChoices';

interface PendingGenerateQuestion {
  runId: string;
  callId: string;
  request: MessageUserRequest;
  card?: MessageUserCard;
}

interface CreateWithPiPaneProps {
  hasModel: boolean;
  canGenerateWithPi: boolean;
  nlRequest: string;
  generating: boolean;
  error: string | null;
  cancelRef: RefObject<(() => void) | null>;
  onNlRequestChange(value: string): void;
  onGeneratingChange(generating: boolean): void;
  onError(message: string | null): void;
  onDraftReady(draft: { label: string; prompt: string; summary: string }): void;
  onConfigureModel(): void;
  onBackOrClose(): void;
  onGenerateWithPi?(
    requestId: string,
    userRequest: string,
    onProgress: (event: GenerateCustomActionProgressEvent) => void,
  ): Promise<GenerateCustomActionReply>;
  onRespondGenerateQuestion?(
    runId: string,
    callId: string,
    response: MessageUserResponse,
  ): Promise<boolean>;
  onCancelGenerate?(runId: string): Promise<void>;
}

export function CreateWithPiPane(props: CreateWithPiPaneProps) {
  const { t } = useI18n();
  const [statusLabel, setStatusLabel] = useState('');
  const [pendingQuestion, setPendingQuestion] = useState<PendingGenerateQuestion | null>(null);
  const [liveCard, setLiveCard] = useState<MessageUserCard | null>(null);
  const [stopping, setStopping] = useState(false);
  const activeRun = useRef<{ id: string; stopping: boolean } | null>(null);
  const latestCancelRef = useRef(props.onCancelGenerate);
  latestCancelRef.current = props.onCancelGenerate;

  function finishGenerate() {
    activeRun.current = null;
    setStopping(false);
    props.onGeneratingChange(false);
    setPendingQuestion(null);
    setLiveCard(null);
    setStatusLabel('');
  }

  async function handleCancelGenerate() {
    const run = activeRun.current;
    if (!run || run.stopping) return;
    if (!props.onCancelGenerate) {
      finishGenerate();
      return;
    }
    run.stopping = true;
    setStopping(true);
    props.onError(null);
    try {
      // A cancellation acknowledgement is not the final draft reply.
      await props.onCancelGenerate(run.id);
    } catch (err) {
      if (activeRun.current !== run) return;
      run.stopping = false;
      setStopping(false);
      props.onError(err instanceof Error ? err.message : t.workbench.genericOperationFailed);
    }
  }

  useImperativeHandle(props.cancelRef, () => handleCancelGenerate);

  useEffect(() => () => {
    const run = activeRun.current;
    activeRun.current = null;
    if (run && !run.stopping) void latestCancelRef.current?.(run.id).catch(() => {});
  }, []);

  async function handleGenerate() {
    if (!props.onGenerateWithPi || activeRun.current || props.generating) return;
    const trimmed = props.nlRequest.trim();
    if (!trimmed) {
      props.onError(t.actions.createPromptRequired);
      return;
    }
    const run = { id: crypto.randomUUID(), stopping: false };
    activeRun.current = run;
    props.onGeneratingChange(true);
    props.onError(null);
    setStatusLabel(t.actions.createInspectingStatus);

    try {
      const reply = await props.onGenerateWithPi(run.id, trimmed, (event) => {
        if (activeRun.current !== run || event.runId !== run.id) return;
        setStatusLabel(event.statusLabel);
        if (event.card) setLiveCard(event.card);
        if (event.status === 'needsDecision' && event.pendingCallId && event.questionnaire) {
          setPendingQuestion({
            runId: event.runId,
            callId: event.pendingCallId,
            request: event.questionnaire,
            ...(event.card ? { card: event.card } : {}),
          });
        } else if (event.status === 'running') {
          setPendingQuestion(null);
        }
      });
      if (activeRun.current !== run || run.stopping) return;
      if (reply.status === 'done' && reply.draft) props.onDraftReady(reply.draft);
    } catch (err) {
      if (activeRun.current === run) {
        props.onError(err instanceof Error ? err.message : t.actions.createFailedFallback);
      }
    } finally {
      if (activeRun.current === run) finishGenerate();
    }
  }

  return (
    <div className="create-pi-pane">
      <div className="custom-action-shell-body scroll-area">
        {!props.hasModel ? (
          <Empty className="model-empty">
            <EmptyMedia className="empty-badge"><Icon name="cpu" /></EmptyMedia>
            <EmptyDescription className="muted">{t.actions.createNeedsModel}</EmptyDescription>
            <Button className="primary compact" onClick={props.onConfigureModel}>
              <Icon name="settings" />
              {t.primaryActions.configureModel}
            </Button>
          </Empty>
        ) : (
          <>
            <FieldLabel className="form-field">
              <span>{t.actions.createDescribeLabel}</span>
              <Textarea
                data-autofocus
                rows={4}
                maxLength={CUSTOM_ACTION_LIMITS.maxGenerateRequestChars}
                disabled={props.generating}
                value={props.nlRequest}
                onChange={(event) => {
                  props.onError(null);
                  props.onNlRequestChange(event.target.value);
                }}
                placeholder={t.actions.createDescribePlaceholder}
              />
            </FieldLabel>

            {props.generating && !pendingQuestion && (
              <div className="create-pi-status" role="status" aria-live="polite">
                <Spinner />
                <span className="truncate">{statusLabel || t.actions.createInspectingStatus}</span>
              </div>
            )}

            {!pendingQuestion && liveCard?.blocks && liveCard.blocks.length > 0 && (
              <div className="create-pi-question">
                {liveCard.title && <p className="create-pi-question-text">{liveCard.title}</p>}
                <MessageBlocks blocks={liveCard.blocks} editorShort="IDE" />
              </div>
            )}

            {pendingQuestion && (
              <CreateWithPiQuestion
                key={`${pendingQuestion.runId}:${pendingQuestion.callId}`}
                pendingQuestion={pendingQuestion}
                stopping={stopping}
                onRespond={props.onRespondGenerateQuestion}
              />
            )}
          </>
        )}
      </div>

      <div className="overlay-footer">
        {props.error && <Alert className="form-result danger">{props.error}</Alert>}
        <div className="form-actions">
          {props.generating ? (
            <Button className="secondary" disabled={stopping} aria-busy={stopping || undefined} onClick={handleCancelGenerate}>
              {stopping && <Spinner />}
              {t.actions.cancelGenerateButton}
            </Button>
          ) : (
            <>
              <Button className="secondary" onClick={props.onBackOrClose}>
                {t.common.cancel}
              </Button>
              {props.hasModel && (
                <Button
                  className="primary"
                  disabled={!props.canGenerateWithPi || !props.nlRequest.trim()}
                  onClick={() => void handleGenerate()}
                >
                  <Icon name="sparkles" />
                  {t.actions.generateButton}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

type DraftAnswer = { kind: 'submit' } | { kind: 'cancel' } | { kind: 'option'; id: string };

function CreateWithPiQuestion({ pendingQuestion, stopping, onRespond }: {
  pendingQuestion: PendingGenerateQuestion;
  stopping: boolean;
  onRespond: CreateWithPiPaneProps['onRespondGenerateQuestion'];
}) {
  const { t } = useI18n();
  const [activeQuestionIdx, setActiveQuestionIdx] = useState(0);
  const [selectedByQ, setSelectedByQ] = useState<Record<number, string[]>>({});
  const [customByQ, setCustomByQ] = useState<Record<number, string>>({});

  const submittingAnswerRef = useRef(false);
  const [submitting, setSubmitting] = useState<DraftAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const locked = stopping || submitting !== null;

  async function submitInlineAnswer(action: DraftAnswer = { kind: 'submit' }) {
    if (locked || submittingAnswerRef.current || !onRespond) return;
    submittingAnswerRef.current = true;
    setSubmitting(action);
    setError(null);
    const { runId, callId } = pendingQuestion;
    const cancelled = action.kind === 'cancel';
    const selMap = action.kind === 'option' ? { [activeQuestionIdx]: [action.id] } : selectedByQ;
    const answers: MessageUserAnswer[] = [];
    const unanswered: number[] = [];

    if (cancelled) {
      pendingQuestions.forEach((_, idx) => unanswered.push(idx));
    } else {
      pendingQuestions.forEach((q, idx) => {
        const ids = selMap[idx] ?? [];
        const customText = (customByQ[idx] ?? '').trim();
        const labels = ids
          .map((id) => q.options.find((opt) => opt.id === id)?.label)
          .filter((item): item is string => Boolean(item));
        if (labels.length === 0 && !customText) {
          unanswered.push(idx);
        } else {
          answers.push({
            questionIndex: idx,
            questionId: q.id,
            header: q.header,
            selectedOptionIds: ids,
            selectedLabels: labels,
            ...(customText ? { customText } : {}),
          });
        }
      });
    }

    try {
      const accepted = await onRespond(runId, callId, { cancelled, answers, unanswered });
      // Accepted answers stay locked until progress replaces this keyed question.
      if (accepted) return;
      setError(t.actions.createReplyFailed);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.actions.createReplyFailed);
    }
    submittingAnswerRef.current = false;
    setSubmitting(null);
  }

  const pendingQuestions = pendingQuestion.request.questions ?? [];
  const currentQuestion = pendingQuestions.length > 0
    ? pendingQuestions[Math.min(activeQuestionIdx, pendingQuestions.length - 1)]
    : undefined;
  const isSingleQuick = pendingQuestions.length === 1 && !pendingQuestions[0].multiSelect;
  const choiceMode = isSingleQuick ? 'quick' : currentQuestion?.multiSelect ? 'multiple' : 'single';
  const currentSelectedIds = selectedByQ[activeQuestionIdx] ?? [];
  const currentCustom = customByQ[activeQuestionIdx] ?? '';
  const answered = pendingQuestions.map((_, idx) =>
    Boolean(selectedByQ[idx]?.length || customByQ[idx]?.trim()),
  );
  const hasAnyAnswer = answered.some(Boolean);

  function chooseOption(id: string) {
    if (!currentQuestion || locked) return;
    setError(null);
    if (isSingleQuick) {
      void submitInlineAnswer({ kind: 'option', id });
      return;
    }
    setSelectedByQ((previous) => {
      const selected = previous[activeQuestionIdx] ?? [];
      const next = currentQuestion.multiSelect
        ? (selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id])
        : [id];
      return { ...previous, [activeQuestionIdx]: next };
    });
  }

  if (!currentQuestion) return null;
  return (
    <Tabs className="create-pi-question" value={activeQuestionIdx}
      onValueChange={(index) => { if (!locked && typeof index === 'number') setActiveQuestionIdx(index); }}>
      {pendingQuestion.card?.blocks && pendingQuestion.card.blocks.length > 0 && (
        <MessageBlocks blocks={pendingQuestion.card.blocks} editorShort="IDE" />
      )}
      {pendingQuestions.length > 1 && (
        <TabsList className="questionnaire-tabs" aria-label={t.actions.createQuestionsLabel}>
          {pendingQuestions.map((item, idx) => (
            <TabsTrigger
              key={item.id}
              value={idx}
              disabled={locked}
              aria-label={answered[idx] ? t.actions.answeredQuestionLabel(item.header) : undefined}
              className={`questionnaire-tab ${idx === activeQuestionIdx ? 'is-active' : ''} ${answered[idx] ? 'is-answered' : ''}`}
            >
              <span className="questionnaire-tab-dot" aria-hidden="true" />
              <span className="truncate">{item.header}</span>
            </TabsTrigger>
          ))}
        </TabsList>
      )}
      <TabsContent className="questionnaire-content" value={activeQuestionIdx} tabIndex={-1}
        role={pendingQuestions.length > 1 ? 'tabpanel' : undefined}>
        <p className="create-pi-question-text">{currentQuestion.question}</p>
        <QuestionnaireChoices className="option-card-list" mode={choiceMode} label={currentQuestion.question}
          selectedId={currentSelectedIds[0]} disabled={locked} onChoose={chooseOption}>
          {currentQuestion.options.map((opt) => {
            const isSelected = currentSelectedIds.includes(opt.id);
            const pending = submitting?.kind === 'option' && submitting.id === opt.id;
            return (
              <QuestionnaireChoice
                key={opt.id}
                id={opt.id}
                mode={choiceMode}
                selected={isSelected}
                disabled={locked}
                pending={pending}
                className={`option-card ${opt.recommended ? 'is-recommended' : ''} ${isSelected ? 'is-selected' : ''}`}
                onChoose={chooseOption}
              >
                <span className="option-card-content">
                  <span className="option-card-title-row">
                    <span className="option-card-label">{opt.label}</span>
                    {opt.recommended && <Badge className="option-recommended-badge">{t.dock.recommendedBadge}</Badge>}
                  </span>
                  <span className="option-card-desc muted">{opt.description}</span>
                </span>
                {pending && <Spinner />}
              </QuestionnaireChoice>
            );
          })}
        </QuestionnaireChoices>
        <div className="message-reply">
          <Input
            aria-label={t.dock.customOptionPlaceholder}
            value={currentCustom}
            disabled={locked}
            onChange={(event) => {
              setError(null);
              setCustomByQ((prev) => ({ ...prev, [activeQuestionIdx]: event.target.value }));
            }}
            placeholder={t.dock.customOptionPlaceholder}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && currentCustom.trim()) {
                event.preventDefault();
                const missing = answered.indexOf(false);
                if (missing !== -1) setActiveQuestionIdx(missing);
                else void submitInlineAnswer();
              }
            }}
          />
        </div>
        {error && <Alert className="form-result danger">{error}</Alert>}
        <div className="questionnaire-footer">
          <Button className="secondary compact" disabled={locked} aria-busy={submitting?.kind === 'cancel' || undefined}
            onClick={() => void submitInlineAnswer({ kind: 'cancel' })}>
            {submitting?.kind === 'cancel' && <Spinner />}
            {t.dock.cancelQuestion}
          </Button>
          {(!isSingleQuick || currentCustom.trim()) && (
            <Button className="primary compact" disabled={!hasAnyAnswer || locked} aria-busy={submitting?.kind === 'submit' || undefined}
              onClick={() => void submitInlineAnswer()}>
              {submitting?.kind === 'submit' && <Spinner />}
              {t.dock.submitAnswers}
            </Button>
          )}
        </div>
      </TabsContent>
    </Tabs>
  );
}
