import { useRef, useState } from 'react';
import {
  CUSTOM_ACTION_LIMITS,
  normalizeCustomActionPrompt,
  sanitizeCustomActionConfig,
  type CustomActionConfig,
  type GenerateCustomActionProgressEvent,
  type GenerateCustomActionReply,
} from '../../../shared/custom-action-protocol';
import type { MessageUserResponse } from '../../../shared/message-user-protocol';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/controls';
import { Overlay } from '../../ui/Overlay';
import { Alert } from '../../ui/shadcn/alert';
import { Button } from '../../ui/shadcn/button';
import { Checkbox } from '../../ui/shadcn/checkbox';
import { FieldLabel } from '../../ui/shadcn/field';
import { Input } from '../../ui/shadcn/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../ui/shadcn/tabs';
import { Textarea } from '../../ui/shadcn/textarea';
import { ThinkingLevelField } from '../settings/ThinkingLevelField';
import {
  classifyCustomActionSyncTarget,
  type CustomActionSyncRepoTarget,
} from '../workbench/state/workbench';
import { ActionSyncRepoPicker } from './ActionSyncRepoPicker';
import { CreateWithPiPane } from './CreateWithPiPane';
import { CustomActionDeleteConfirmation } from './CustomActionDeleteConfirmation';

interface Props {
  repositoryName: string;
  existingActions: CustomActionConfig[];
  initialAction?: CustomActionConfig;
  initialMode?: 'manual' | 'create';
  otherRepositories: CustomActionSyncRepoTarget[];
  hasModel: boolean;
  canGenerateWithPi: boolean;
  covered?: boolean;
  depth?: number;
  onBack?(): void;
  backLabel?: string;
  onClose(): void;
  onSave(action: CustomActionConfig, selectAsActive: boolean, syncTargetRepositoryIds: string[]): void;
  onDelete?(actionId: string): void;
  onResetWriteTrust?(actionId: string): void;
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
  onConfigureModel(): void;
}

export function CustomActionModal(props: Props) {
  const { t } = useI18n();
  const isEditing = Boolean(props.initialAction);
  const [mode, setMode] = useState<'manual' | 'create'>(
    isEditing ? 'manual' : props.initialMode ?? 'manual',
  );
  const [label, setLabel] = useState(props.initialAction?.label ?? '');
  const [prompt, setPrompt] = useState(props.initialAction?.prompt ?? '');
  const [thinkingLevel, setThinkingLevel] = useState(props.initialAction?.thinkingLevel);
  const [nlRequest, setNlRequest] = useState('');
  const [generating, setGenerating] = useState(false);
  const [selectAfterSave, setSelectAfterSave] = useState(!isEditing);
  const [draftSummary, setDraftSummary] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedSyncRepoIds, setSelectedSyncRepoIds] = useState<string[]>([]);
  const cancelGenerateRef = useRef<(() => void) | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const deleteTrigger = useRef<HTMLButtonElement>(null);
  const saved = useRef(false);

  const syncTargets = props.otherRepositories.map((repo) => ({
    ...repo,
    status: classifyCustomActionSyncTarget(repo.existingActions, {
      id: props.initialAction?.id,
      templateKey: props.initialAction?.templateKey,
      label,
    }),
  }));
  const selectableSyncIds = syncTargets
    .filter((repo) => repo.status !== 'full')
    .map((repo) => repo.id);
  const effectiveSelectedSyncIds = selectedSyncRepoIds.filter((id) => selectableSyncIds.includes(id));
  const allSyncSelected = selectableSyncIds.length > 0
    && effectiveSelectedSyncIds.length === selectableSyncIds.length;

  function toggleSelectAllSyncRepos() {
    setSelectedSyncRepoIds(allSyncSelected ? [] : selectableSyncIds);
  }

  function toggleSyncRepo(repoId: string) {
    setSelectedSyncRepoIds((prev) =>
      prev.includes(repoId) ? prev.filter((id) => id !== repoId) : [...prev, repoId],
    );
  }

  function handleSave(event: React.FormEvent) {
    event.preventDefault();
    if (confirmDelete || saved.current) return;
    const cleanLabel = label.trim();
    const cleanPrompt = normalizeCustomActionPrompt(prompt);
    if (!cleanLabel) {
      setError(t.actions.validationLabelRequired);
      return;
    }
    if (!cleanPrompt) {
      setError(t.actions.validationPromptRequired);
      return;
    }
    const duplicate = props.existingActions.some(
      (item) => item.id !== props.initialAction?.id
        && item.label.trim().toLowerCase() === cleanLabel.toLowerCase(),
    );
    if (duplicate) {
      setError(t.actions.validationDuplicateLabel);
      return;
    }
    const built = sanitizeCustomActionConfig({
      id: props.initialAction?.id ?? `act-${crypto.randomUUID().slice(0, 12)}`,
      ...(props.initialAction?.templateKey ? { templateKey: props.initialAction.templateKey } : {}),
      label: cleanLabel,
      prompt: cleanPrompt,
      thinkingLevel,
    });
    saved.current = true;
    setError(null);
    props.onSave(built, selectAfterSave, effectiveSelectedSyncIds);
  }

  const title = isEditing ? t.actions.editModalTitle : t.actions.newModalTitle;
  const handleBackOrClose = () => {
    cancelGenerateRef.current?.();
    if (props.onBack) props.onBack();
    else props.onClose();
  };

  return (
    <Overlay
      title={title}
      covered={props.covered}
      depth={props.depth}
      variant={props.onBack ? 'drill' : 'sheet'}
      onBack={props.onBack ? handleBackOrClose : undefined}
      backLabel={props.backLabel}
      onEscape={generating ? () => cancelGenerateRef.current?.() : undefined}
      onClose={() => { cancelGenerateRef.current?.(); props.onClose(); }}
    >
      <Tabs className="custom-action-modal" value={mode} onValueChange={(next) => {
        if (generating || (next !== 'manual' && next !== 'create')) return;
        setError(null);
        setMode(next);
      }}>
        <div className="custom-action-shell-head">
          <div className="custom-action-repo-meta">
            <Icon name="folder" />
            <span className="mono truncate" title={props.repositoryName}>{props.repositoryName}</span>
          </div>

          {!isEditing && (
            <TabsList className="action-mode-tabs" aria-label={t.actions.creationModeLabel}>
              <TabsTrigger value="manual" className={mode === 'manual' ? 'is-active' : ''} disabled={generating}>
                <Icon name="pencil" />{t.actions.modeManual}
              </TabsTrigger>
              <TabsTrigger value="create" className={mode === 'create' ? 'is-active' : ''} disabled={generating}>
                <Icon name="sparkles" />{t.actions.modeCreateWithPi}
              </TabsTrigger>
            </TabsList>
          )}
        </div>

        <TabsContent value={mode} className="custom-action-mode-content" role={isEditing ? undefined : 'tabpanel'} tabIndex={-1}>
          {mode === 'create' && !isEditing ? (
            <CreateWithPiPane
              hasModel={props.hasModel}
              canGenerateWithPi={props.canGenerateWithPi}
              nlRequest={nlRequest}
              generating={generating}
              error={error}
              cancelRef={cancelGenerateRef}
              onNlRequestChange={setNlRequest}
              onGeneratingChange={setGenerating}
              onError={setError}
              onDraftReady={(draft) => {
                setLabel(draft.label);
                setPrompt(draft.prompt);
                setDraftSummary(draft.summary);
                setMode('manual');
              }}
              onConfigureModel={props.onConfigureModel}
              onBackOrClose={handleBackOrClose}
              onGenerateWithPi={props.onGenerateWithPi}
              onRespondGenerateQuestion={props.onRespondGenerateQuestion}
              onCancelGenerate={props.onCancelGenerate}
            />
          ) : (
            <form className="custom-action-form" onChange={() => setError(null)} onSubmit={handleSave}>
              <div className="custom-action-shell-body scroll-area">
                {draftSummary && (
                  <div className="draft-summary-banner">
                    <Icon name="sparkles" />
                    <span>{draftSummary}</span>
                  </div>
                )}

                <FieldLabel className="form-field">
                  <span>{t.actions.labelField}</span>
                  <Input
                    data-autofocus
                    maxLength={CUSTOM_ACTION_LIMITS.maxLabelChars}
                    value={label}
                    onChange={(event) => setLabel(event.target.value)}
                    placeholder={t.actions.labelPlaceholder}
                  />
                </FieldLabel>

                <FieldLabel className="form-field">
                  <span>{t.actions.promptField}</span>
                  <Textarea
                    className="mono"
                    rows={5}
                    maxLength={CUSTOM_ACTION_LIMITS.maxPromptChars}
                    value={prompt}
                    onChange={(event) => setPrompt(event.target.value)}
                    placeholder={t.actions.promptPlaceholder}
                    spellCheck={false}
                  />
                </FieldLabel>

                <ThinkingLevelField scope="action" value={thinkingLevel} onChange={setThinkingLevel} />

                {!isEditing && (
                  <FieldLabel className="dont-ask-toggle">
                    <Checkbox
                      checked={selectAfterSave}
                      aria-label={t.actions.selectAfterSaveLabel}
                      onCheckedChange={setSelectAfterSave}
                    />
                    <span>{t.actions.selectAfterSaveLabel}</span>
                  </FieldLabel>
                )}

                <ActionSyncRepoPicker
                  syncTargets={syncTargets}
                  selectableSyncIds={selectableSyncIds}
                  effectiveSelectedSyncIds={effectiveSelectedSyncIds}
                  onToggleSelectAll={toggleSelectAllSyncRepos}
                  onToggleRepo={toggleSyncRepo}
                />
              </div>

              <div className="overlay-footer">
                {error && <Alert className="form-result danger">{error}</Alert>}
                {confirmDelete && props.initialAction && (
                  <CustomActionDeleteConfirmation
                    label={props.initialAction.label}
                    returnFocus={deleteTrigger}
                    onCancel={() => setConfirmDelete(false)}
                    onConfirm={() => {
                      setConfirmDelete(false);
                      if (props.initialAction) props.onDelete?.(props.initialAction.id);
                    }}
                  />
                )}
                <div className="form-actions">
                  <div>
                    {isEditing && props.onDelete && props.initialAction && (
                      <Button
                        ref={deleteTrigger}
                        className="secondary danger-action"
                        aria-haspopup="dialog"
                        onClick={() => setConfirmDelete(true)}
                      >
                        <Icon name="trash" />
                        {t.actions.deleteButton}
                      </Button>
                    )}
                  </div>
                  <div className="row">
                    <Button className="secondary" onClick={handleBackOrClose}>
                      {t.common.cancel}
                    </Button>
                    <Button type="submit" className="primary" disabled={confirmDelete}>
                      {effectiveSelectedSyncIds.length > 0
                        ? t.actions.saveAndSyncButton(effectiveSelectedSyncIds.length)
                        : t.actions.saveButton}
                    </Button>
                  </div>
                </div>
              </div>
            </form>
          )}
        </TabsContent>
      </Tabs>
    </Overlay>
  );
}
