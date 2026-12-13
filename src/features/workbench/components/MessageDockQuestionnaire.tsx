import { useEffect, useRef, useState } from 'react';
import type {
  MessageQuestionItem,
  MessageUserAnswer,
  MessageUserRequest,
  MessageUserResponse,
} from '../../../../shared/message-user-protocol';
import { useI18n } from '../../../i18n';
import { Badge } from '../../../ui/shadcn/badge';
import { Button } from '../../../ui/shadcn/button';
import { Spinner } from '../../../ui/shadcn/spinner';
import { Checkbox } from '../../../ui/shadcn/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../../ui/shadcn/collapsible';
import { FieldLabel } from '../../../ui/shadcn/field';
import { Input } from '../../../ui/shadcn/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../../ui/shadcn/tabs';
import { Icon } from '../../../ui/controls';
import { QuestionnaireChoice, QuestionnaireChoices } from './QuestionnaireChoices';

type PendingAction =
  | { kind: 'option'; optionId: string }
  | { kind: 'submit' }
  | { kind: 'cancel' }
  | { kind: 'custom' }
  | null;

interface MessageDockQuestionnaireProps {
  messageId: string;
  questionnaire: MessageUserRequest;
  questions: MessageQuestionItem[];
  busy: boolean;
  onSubmit(response: MessageUserResponse): void | Promise<boolean | void>;
}

export function MessageDockQuestionnaire({
  messageId,
  questionnaire,
  questions,
  busy,
  onSubmit,
}: MessageDockQuestionnaireProps) {
  const { t } = useI18n();
  const [activeQuestionIdx, setActiveQuestionIdx] = useState(0);
  const [selectedByQuestion, setSelectedByQuestion] = useState<Record<number, string[]>>({});
  const [customByQuestion, setCustomByQuestion] = useState<Record<number, string>>({});
  const [expandedPreviewKey, setExpandedPreviewKey] = useState<string | null>(null);
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const submittingRef = useRef(false);
  const activeMessageIdRef = useRef(messageId);
  activeMessageIdRef.current = messageId;

  useEffect(() => {
    setActiveQuestionIdx(0);
    setSelectedByQuestion({});
    setCustomByQuestion({});
    setExpandedPreviewKey(null);
    setDontAskAgain(false);
    setPendingAction(null);
    submittingRef.current = false;
  }, [messageId]);

  const currentQuestion = questions[Math.min(activeQuestionIdx, questions.length - 1)];
  if (!currentQuestion) return null;

  const locked = busy || pendingAction !== null;
  const isSingleQuickSelect = questions.length === 1 && !questions[0].multiSelect;
  const choiceMode = isSingleQuickSelect ? 'quick' : currentQuestion.multiSelect ? 'multiple' : 'single';
  const currentSelectedIds = selectedByQuestion[activeQuestionIdx] ?? [];
  const currentCustomText = customByQuestion[activeQuestionIdx] ?? '';
  const hasAnyQuestionnaireInput = questions.some((_, idx) => (
    (selectedByQuestion[idx]?.length ?? 0) > 0 || Boolean((customByQuestion[idx] ?? '').trim())
  ));

  const buildResponse = (
    overrideSelections?: Record<number, string[]>,
    overrideCustoms?: Record<number, string>,
  ): MessageUserResponse => {
    const selMap = overrideSelections ?? selectedByQuestion;
    const customMap = overrideCustoms ?? customByQuestion;
    const answers: MessageUserAnswer[] = [];
    const unanswered: number[] = [];

    questions.forEach((item, index) => {
      const chosenIds = selMap[index] ?? [];
      const customText = (customMap[index] ?? '').trim();
      const chosenLabels = chosenIds
        .map((id) => item.options.find((opt) => opt.id === id)?.label)
        .filter((label): label is string => Boolean(label));
      if (chosenLabels.length === 0 && !customText) {
        unanswered.push(index);
      } else {
        answers.push({
          questionIndex: index,
          questionId: item.id,
          header: item.header,
          selectedOptionIds: chosenIds,
          selectedLabels: chosenLabels,
          ...(customText ? { customText } : {}),
        });
      }
    });

    return {
      cancelled: false,
      answers,
      unanswered,
      ...(dontAskAgain ? { dontAskAgain: true } : {}),
    };
  };

  const dispatchResponse = async (
    action: Exclude<PendingAction, null>,
    response: MessageUserResponse,
  ) => {
    if (locked || submittingRef.current) return;
    const capturedMessageId = messageId;
    submittingRef.current = true;
    setPendingAction(action);
    try {
      const outcome = await onSubmit(response);
      if (activeMessageIdRef.current !== capturedMessageId) return;
      // Stay locked with the spinner when backend explicitly accepts (`true`) until the
      // incoming progress/state transition replaces this question, closing the IPC->event gap.
      if (outcome !== true) {
        submittingRef.current = false;
        setPendingAction(null);
      }
    } catch {
      if (activeMessageIdRef.current === capturedMessageId) {
        submittingRef.current = false;
        setPendingAction(null);
      }
    }
  };

  const submit = (
    action: Exclude<PendingAction, null>,
    overrideSelections?: Record<number, string[]>,
    overrideCustoms?: Record<number, string>,
  ) => {
    void dispatchResponse(action, buildResponse(overrideSelections, overrideCustoms));
  };

  const cancel = () => {
    void dispatchResponse({ kind: 'cancel' }, {
      cancelled: true,
      answers: [],
      unanswered: questions.map((_, index) => index),
    });
  };

  const chooseOption = (optionId: string) => {
    if (locked) return;
    if (isSingleQuickSelect) {
      submit({ kind: 'option', optionId }, { [activeQuestionIdx]: [optionId] }, customByQuestion);
      return;
    }
    setSelectedByQuestion((previous) => {
      const existing = previous[activeQuestionIdx] ?? [];
      if (currentQuestion.multiSelect) {
        const next = existing.includes(optionId)
          ? existing.filter((id) => id !== optionId)
          : [...existing, optionId];
        return { ...previous, [activeQuestionIdx]: next };
      }
      return { ...previous, [activeQuestionIdx]: [optionId] };
    });
  };

  const isCancelLoading = pendingAction?.kind === 'cancel';
  const isSubmitLoading = pendingAction?.kind === 'submit';
  const isCustomLoading = pendingAction?.kind === 'custom';

  return (
    <>
      <Tabs className="questionnaire-content scroll-area" value={activeQuestionIdx} onValueChange={(index) => {
        if (!locked && typeof index === 'number') setActiveQuestionIdx(index);
      }}>
        {questions.length > 1 && (
          <TabsList className="questionnaire-tabs">
            {questions.map((item, idx) => {
              const answered = (selectedByQuestion[idx]?.length ?? 0) > 0
                || Boolean((customByQuestion[idx] ?? '').trim());
              return (
                <TabsTrigger
                  key={item.id}
                  value={idx}
                  title={item.header}
                  className={`questionnaire-tab ${idx === activeQuestionIdx ? 'is-active' : ''} ${answered ? 'is-answered' : ''}`}
                  disabled={locked}
                >
                  <span className="questionnaire-tab-dot" aria-hidden="true" />
                  <span className="truncate">{item.header}</span>
                </TabsTrigger>
              );
            })}
          </TabsList>
        )}

        <TabsContent className="questionnaire-content" value={activeQuestionIdx} tabIndex={-1}
          role={questions.length > 1 ? 'tabpanel' : undefined}>
          <div className="d2-question-head">
            <div className="d2-question-prompt">{currentQuestion.question}</div>
            {currentQuestion.multiSelect && (
              <span className="muted small">{t.dock.multiSelectHint}</span>
            )}
          </div>

          <QuestionnaireChoices className="d2-option-list scroll-area" mode={choiceMode} label={currentQuestion.question}
            selectedId={currentSelectedIds[0]} disabled={locked} onChoose={chooseOption}>
            {currentQuestion.options.map((option) => {
              const isSelected = currentSelectedIds.includes(option.id);
              const isPrimaryStyle = Boolean(option.recommended && isSingleQuickSelect);
              const isOptionLoading = pendingAction?.kind === 'option' && pendingAction.optionId === option.id;
              const previewKey = `${currentQuestion.id}:${option.id}`;
              const previewOpen = expandedPreviewKey === previewKey;
              return (
                <Collapsible
                  key={option.id}
                  open={previewOpen}
                  onOpenChange={(open) => setExpandedPreviewKey(open ? previewKey : null)}
                  className={`d2-opt-shell ${isPrimaryStyle ? 'is-primary' : ''} ${isSelected ? 'is-selected' : ''} ${locked ? 'is-disabled' : ''} ${isOptionLoading ? 'is-loading' : ''}`}
                >
                  <div className="d2-opt-row">
                    <QuestionnaireChoice
                      id={option.id}
                      mode={choiceMode}
                      selected={isSelected}
                      pending={isOptionLoading}
                      className={`d2-opt-btn ${option.recommended ? 'is-recommended' : ''} ${isSelected ? 'is-selected' : ''}`}
                      disabled={locked}
                      onChoose={chooseOption}
                    >
                      <span className="d2-opt-copy">
                        <span className="d2-opt-label-row">
                          <span className="d2-opt-label">{option.label}</span>
                          {option.recommended && (
                            <Badge className="option-recommended-badge">{t.dock.recommendedBadge}</Badge>
                          )}
                        </span>
                        {option.description && <span className="d2-opt-desc">{option.description}</span>}
                      </span>
                      {isOptionLoading && (
                        <span className="d2-opt-spinner" aria-hidden="true">
                          <Spinner />
                        </span>
                      )}
                    </QuestionnaireChoice>
                    {option.preview && (
                      <CollapsibleTrigger render={<Button className="d2-preview-btn" />}>
                        {previewOpen ? t.dock.hidePreview : t.dock.showPreview}
                      </CollapsibleTrigger>
                    )}
                  </div>
                  {option.preview && (
                    <CollapsibleContent render={<pre />} className="d2-pre d2-preview-pre mono scroll-area">
                      {option.preview}
                    </CollapsibleContent>
                  )}
                </Collapsible>
              );
            })}
          </QuestionnaireChoices>

          <form
            className="d2-composer"
            data-field-focus="frame"
            onSubmit={(event) => {
              event.preventDefault();
              if (locked) return;
              if (isSingleQuickSelect) {
                if (currentCustomText.trim()) {
                  submit({ kind: 'custom' }, {}, { [activeQuestionIdx]: currentCustomText.trim() });
                }
              } else if (hasAnyQuestionnaireInput) {
                submit({ kind: 'submit' });
              }
            }}
          >
            <Input
              data-field-focus="inner"
              aria-label={t.dock.replyLabel}
              value={currentCustomText}
              disabled={locked}
              onChange={(event) => setCustomByQuestion((previous) => ({
                ...previous,
                [activeQuestionIdx]: event.target.value,
              }))}
              placeholder={t.dock.customOptionPlaceholder}
            />
            {isSingleQuickSelect && (
              <Button
                type="submit"
                className="d2-send-btn"
                aria-label={t.dock.sendReply}
                aria-busy={isCustomLoading || undefined}
                tooltip={t.dock.sendReply}
                disabled={!currentCustomText.trim() || locked}
              >
                {isCustomLoading ? <Spinner /> : <Icon name="sendUp" />}
              </Button>
            )}
          </form>
        </TabsContent>
      </Tabs>
      <div className="questionnaire-footer">
        {questionnaire.context?.allowDontAskAgain && (
          <FieldLabel className="dont-ask-toggle">
            <Checkbox
              checked={dontAskAgain}
              disabled={locked}
              aria-label={questionnaire.context.dontAskAgainLabel ?? t.dock.dontAskAgainDefault}
              onCheckedChange={setDontAskAgain}
            />
            <span>{questionnaire.context.dontAskAgainLabel ?? t.dock.dontAskAgainDefault}</span>
          </FieldLabel>
        )}
        <Button
          className={`secondary compact ${isCancelLoading ? 'd2-btn-loading' : ''}`}
          aria-busy={isCancelLoading || undefined}
          disabled={locked}
          onClick={cancel}
        >
          {isCancelLoading && <Spinner className="d2-btn-spinner" />}
          <span>{t.dock.cancelQuestion}</span>
        </Button>
        {!isSingleQuickSelect && (
          <Button
            className={`primary compact ${isSubmitLoading ? 'd2-btn-loading' : ''}`}
            aria-busy={isSubmitLoading || undefined}
            disabled={!hasAnyQuestionnaireInput || locked}
            onClick={() => submit({ kind: 'submit' })}
          >
            {isSubmitLoading && <Spinner className="d2-btn-spinner" />}
            <span>{t.dock.submitAnswers}</span>
          </Button>
        )}
      </div>
    </>
  );
}
