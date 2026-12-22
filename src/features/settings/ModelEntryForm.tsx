import { useEffect, useRef, useState } from 'react';
import type {
  ListModelsInput,
  ModelSaveReply,
  RemoteModelOption,
  SaveModelInput,
  TestConnectionInput,
} from '../../../shared/model-protocol';
import { useI18n } from '../../i18n';
import { Overlay, type OverlayVariant } from '../../ui/Overlay';
import { FieldLabel } from '../../ui/shadcn/field';
import { Input } from '../../ui/shadcn/input';
import { ModelAdvancedFields } from './ModelAdvancedFields';
import { ModelFormFooter, useModelFormFeedback } from './ModelFormFooter';
import { ModelIdField } from './ModelIdField';
import {
  editModelEntryInput,
  newModelEntryInput,
  normalizeModelEntry,
  providerFor,
  resolveDefaultTokenLimits,
  validateModelEntry,
} from './modelProviders';
import type { ApiFormatId, ModelConfiguration, ProviderConnection } from './modelProviders';
import { parseModelTemperature, parseTokenLimit } from './providerConnectionFormUtils';

interface Props {
  overlayVariant?: OverlayVariant;
  covered?: boolean;
  depth?: number;
  onBack?(): void;
  backLabel?: string;
  closeDisabled?: boolean;
  connection: ProviderConnection;
  initialModel?: ModelConfiguration;
  onClose(): void;
  onSaved(reply: ModelSaveReply): void;
  test(input: TestConnectionInput): Promise<string>;
  listModels?(input: ListModelsInput): Promise<RemoteModelOption[]>;
  save(input: SaveModelInput): Promise<ModelSaveReply>;
}

export function ModelEntryForm({
  overlayVariant = 'drill',
  covered,
  depth,
  onBack,
  backLabel,
  closeDisabled,
  connection,
  initialModel,
  onClose,
  onSaved,
  test,
  listModels,
  save,
}: Props) {
  const { locale, t } = useI18n();
  const isEditing = !!initialModel;
  const provider = providerFor(connection.provider);

  const [input, setInput] = useState<SaveModelInput>(() =>
    initialModel ? editModelEntryInput(initialModel) : newModelEntryInput(connection),
  );
  const [contextWindowText, setContextWindowText] = useState<string>(() => {
    const seeded = initialModel ? editModelEntryInput(initialModel) : newModelEntryInput(connection);
    return String(seeded.contextWindow ?? '');
  });
  const [maxOutputTokensText, setMaxOutputTokensText] = useState<string>(() => {
    const seeded = initialModel ? editModelEntryInput(initialModel) : newModelEntryInput(connection);
    return String(seeded.maxOutputTokens ?? '');
  });
  const [temperatureText, setTemperatureText] = useState(() => String(input.temperature ?? ''));
  const [advancedOpen, setAdvancedOpen] = useState<boolean>(() => {
    if (!initialModel) return false;
    const format = initialModel.apiFormat ?? provider.defaultApiFormat;
    const defaults = resolveDefaultTokenLimits(connection.provider, format, initialModel.modelId);
    return format !== provider.defaultApiFormat
      || initialModel.temperature !== undefined
      || Boolean(initialModel.thinkingLevel && initialModel.thinkingLevel !== 'off')
      || (initialModel.contextWindow !== undefined && initialModel.contextWindow !== defaults.contextWindow)
      || (initialModel.maxOutputTokens !== undefined && initialModel.maxOutputTokens !== defaults.maxOutputTokens);
  });
  const [failedSignature, setFailedSignature] = useState<string | null>(null);
  const [operation, setOperation] = useState<'idle' | 'testing' | 'saving'>('idle');
  const { formRef, result, setResult, reportIssue } = useModelFormFeedback(setAdvancedOpen);
  const [fetchedModels, setFetchedModels] = useState<RemoteModelOption[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [fetchStatus, setFetchStatus] = useState<string | null>(null);

  const generation = useRef(0);
  const fetchGeneration = useRef(0);
  const inFlight = useRef<number | null>(null);
  const autoLimitsRef = useRef<{ contextWindow: number; maxOutputTokens: number }>(
    resolveDefaultTokenLimits(
      connection.provider,
      initialModel?.apiFormat ?? provider.defaultApiFormat,
      initialModel?.modelId ?? '',
    ),
  );
  const modelNameEdited = useRef(isEditing);

  useEffect(() => () => {
    generation.current += 1;
    fetchGeneration.current += 1;
  }, []);

  const effectiveFormat = input.apiFormat ?? provider.defaultApiFormat;
  const defaultLimits = resolveDefaultTokenLimits(connection.provider, effectiveFormat, input.modelId);

  function resetAsyncState() {
    generation.current += 1;
    inFlight.current = null;
    setFailedSignature(null);
    setResult(null);
    setOperation('idle');
  }

  function applyAutoLimits(
    nextLimits: { contextWindow: number; maxOutputTokens: number },
    baseInput: SaveModelInput,
  ) {
    const prevLimits = autoLimitsRef.current;
    const useDefaultCtx = !contextWindowText.trim() || contextWindowText.trim() === String(prevLimits.contextWindow);
    const useDefaultOut = !maxOutputTokensText.trim() || maxOutputTokensText.trim() === String(prevLimits.maxOutputTokens);
    const nextCtx = useDefaultCtx ? nextLimits.contextWindow : baseInput.contextWindow;
    const nextOut = useDefaultOut ? nextLimits.maxOutputTokens : baseInput.maxOutputTokens;
    autoLimitsRef.current = nextLimits;
    resetAsyncState();
    setInput({ ...baseInput, contextWindow: nextCtx, maxOutputTokens: nextOut });
    if (useDefaultCtx) setContextWindowText(String(nextLimits.contextWindow));
    if (useDefaultOut) setMaxOutputTokensText(String(nextLimits.maxOutputTokens));
  }

  function changeModelId(nextModelId: string) {
    const nextDefaults = resolveDefaultTokenLimits(connection.provider, effectiveFormat, nextModelId);
    const name = modelNameEdited.current ? input.name : nextModelId.trim();
    applyAutoLimits(nextDefaults, { ...input, modelId: nextModelId, name });
  }

  function selectFetchedModel(option: RemoteModelOption) {
    const presetDefaults = resolveDefaultTokenLimits(connection.provider, effectiveFormat, option.id);
    const nextCtx = option.contextWindow ?? presetDefaults.contextWindow;
    const rawOut = option.maxOutputTokens ?? presetDefaults.maxOutputTokens;
    const nextOut = Math.min(rawOut, nextCtx);
    const nextName = modelNameEdited.current ? input.name : option.displayName || option.id;
    applyAutoLimits(
      { contextWindow: nextCtx, maxOutputTokens: nextOut },
      { ...input, modelId: option.id, name: nextName },
    );
  }

  function changeApiFormat(nextFormat: ApiFormatId) {
    const nextDefaults = resolveDefaultTokenLimits(connection.provider, nextFormat, input.modelId);
    applyAutoLimits(nextDefaults, { ...input, apiFormat: nextFormat });
  }

  async function handleFetchModels() {
    if (!listModels || fetchingModels || operation === 'saving') return;
    const version = ++fetchGeneration.current;
    setFetchingModels(true);
    setFetchError(null);
    setFetchStatus(null);
    try {
      const models = await listModels({
        kind: 'existingConnection',
        connectionId: connection.id,
        apiFormat: effectiveFormat,
        locale,
      });
      if (fetchGeneration.current !== version) return;
      setFetchedModels(models);
      setFetchStatus(models.length > 0 ? null : t.modelForm.fetchedModelsEmpty);
    } catch (err) {
      if (fetchGeneration.current !== version) return;
      const message = err instanceof Error
        ? err.message
        : typeof err === 'string'
          ? err
          : t.modelForm.fetchModelsErrorFallback;
      setFetchError(message);
    } finally {
      if (fetchGeneration.current === version) setFetchingModels(false);
    }
  }

  const currentSignature = JSON.stringify([
    connection.id,
    input.modelId.trim(),
    effectiveFormat,
    contextWindowText.trim(),
    maxOutputTokensText.trim(),
    temperatureText.trim(),
  ]);

  async function submit(kind: 'testing' | 'saving') {
    if (inFlight.current !== null) return;
    const candidate: SaveModelInput = {
      ...input,
      connectionId: connection.id,
      contextWindow: parseTokenLimit(contextWindowText, defaultLimits.contextWindow),
      maxOutputTokens: parseTokenLimit(maxOutputTokensText, defaultLimits.maxOutputTokens),
      temperature: parseModelTemperature(temperatureText),
      locale,
    };
    const issue = validateModelEntry(connection.provider, candidate, locale);
    if (issue) return reportIssue(issue);
    const normalized = normalizeModelEntry(connection.provider, candidate);
    const version = ++generation.current;
    inFlight.current = version;
    setResult(null);

    try {
      if (kind === 'testing') {
        setOperation('testing');
        const summary = await test({
          kind: 'connectionModel',
          connectionId: connection.id,
          modelId: normalized.modelId,
          apiFormat: normalized.apiFormat,
          contextWindow: normalized.contextWindow,
          maxOutputTokens: normalized.maxOutputTokens,
          ...(normalized.temperature !== undefined ? { temperature: normalized.temperature } : {}),
          locale,
        });
        if (generation.current === version) {
          setFailedSignature(null);
          setResult({ ok: true, text: summary });
        }
        return;
      }

      setOperation('saving');
      const reply = await save(normalized);
      if (generation.current === version) {
        onSaved(reply);
      }
    } catch (err) {
      if (generation.current === version) {
        if (kind === 'testing') setFailedSignature(currentSignature);
        const message = err instanceof Error
          ? err.message
          : typeof err === 'string'
            ? err
            : kind === 'testing'
              ? t.modelForm.testErrorFallback
              : t.modelForm.saveErrorFallback;
        setResult({ ok: false, text: message });
      }
    } finally {
      if (inFlight.current === version) inFlight.current = null;
      if (generation.current === version) setOperation('idle');
    }
  }

  const submitLabel = failedSignature === currentSignature
    ? t.modelForm.saveAnyway
    : isEditing
      ? t.modelForm.saveChanges
      : t.modelForm.saveModel;

  return (
    <Overlay
      title={isEditing ? t.modelForm.editModelTitle : t.modelForm.addModelTitle}
      covered={covered}
      depth={depth}
      onBack={operation === 'saving' ? undefined : onBack}
      backLabel={backLabel}
      closeDisabled={closeDisabled || operation === 'saving'}
      onClose={onClose}
      variant={overlayVariant}
    >
      <form
        ref={formRef}
        className="model-form"
        data-form-mode={isEditing ? 'edit-model' : 'add-model'}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit('saving');
        }}
      >
        <div className="model-form-body scroll-area">
          <div className="connection-identity-card">
            <div className="row min-width-zero">
              <strong className="truncate" title={connection.name}>{connection.name}</strong>
              <span className="muted small">{t.providers[connection.provider]}</span>
              {connection.keyHint && <span className="mono model-key-hint">{connection.keyHint}</span>}
            </div>
            {connection.baseUrl && <p className="mono muted small truncate" title={connection.baseUrl}>{connection.baseUrl}</p>}
          </div>

          <ModelIdField
            value={input.modelId}
            invalid={result?.field === 'model-id'}
            placeholder={provider.model}
            disabled={operation === 'saving'}
            autoFocus
            fetchedModels={fetchedModels}
            fetching={fetchingModels}
            fetchError={fetchError}
            fetchStatus={fetchStatus}
            canFetch={Boolean(listModels)}
            onValueChange={changeModelId}
            onSelectModel={selectFetchedModel}
            onFetchModels={() => void handleFetchModels()}
          />
          <FieldLabel>
            {t.modelForm.displayNameLabel}
            <Input
              data-field="model-name"
              disabled={operation === 'saving'}
              value={input.name}
              onChange={(event) => {
                modelNameEdited.current = true;
                setInput({ ...input, name: event.target.value });
              }}
              placeholder={t.modelForm.displayNamePlaceholder}
            />
          </FieldLabel>

          <ModelAdvancedFields
            open={advancedOpen}
            invalidField={result?.field}
            disabled={operation === 'saving'}
            effectiveFormat={effectiveFormat}
            thinkingLevel={input.thinkingLevel ?? 'off'}
            contextWindowText={contextWindowText}
            maxOutputTokensText={maxOutputTokensText}
            temperatureText={temperatureText}
            defaultLimits={defaultLimits}
            onOpenChange={setAdvancedOpen}
            onChangeApiFormat={changeApiFormat}
            onChangeThinkingLevel={(level) => {
              resetAsyncState();
              setInput({ ...input, thinkingLevel: level === 'off' ? undefined : level });
            }}
            onChangeTemperature={(value) => {
              resetAsyncState();
              setTemperatureText(value);
            }}
            onChangeContextWindow={(value) => {
              resetAsyncState();
              setContextWindowText(value);
            }}
            onChangeMaxOutputTokens={(value) => {
              resetAsyncState();
              setMaxOutputTokensText(value);
            }}
          />
        </div>

        <ModelFormFooter
          result={result}
          operation={operation}
          submitLabel={submitLabel}
          onTest={() => void submit('testing')}
          onCancel={onBack ?? onClose}
        />
      </form>
    </Overlay>
  );
}
