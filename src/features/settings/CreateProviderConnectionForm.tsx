import { useEffect, useId, useRef, useState } from 'react';
import type {
  CreateProviderConnectionInput,
  RemoteModelOption,
} from '../../../shared/model-protocol';
import { useI18n } from '../../i18n';
import { HelpTip } from '../../ui/controls';
import { Overlay } from '../../ui/Overlay';
import { Field, FieldLabel, FieldLegend, FieldSet } from '../../ui/shadcn/field';
import { Input } from '../../ui/shadcn/input';
import { RadioGroup, RadioGroupItem } from '../../ui/shadcn/radio-group';
import { ModelAdvancedFields } from './ModelAdvancedFields';
import { ModelFormFooter, useModelFormFeedback } from './ModelFormFooter';
import { ModelIdField } from './ModelIdField';
import {
  newProviderConnectionInput,
  normalizeCreateProviderConnection,
  providerFor,
  providers,
  resolveDefaultTokenLimits,
  validateProviderCredentials,
  validateCreateProviderConnection,
} from './modelProviders';
import type { ApiFormatId } from './modelProviders';
import {
  parseModelTemperature,
  parseTokenLimit,
  sanitizeModelError,
  type CreateProviderConnectionFormProps,
} from './providerConnectionFormUtils';

export function CreateProviderConnectionForm({
  keepActiveModel,
  overlayVariant = 'drill',
  covered,
  depth,
  onBack,
  backLabel,
  closeDisabled,
  onClose,
  onCreated,
  test,
  listModels,
  create,
}: CreateProviderConnectionFormProps) {
  const { locale, t } = useI18n();
  const apiKeyInputId = useId();
  const [input, setInput] = useState<CreateProviderConnectionInput>(() =>
    newProviderConnectionInput('anthropic', locale),
  );
  const [contextWindowText, setContextWindowText] = useState<string>(() =>
    String(newProviderConnectionInput('anthropic', locale).contextWindow ?? ''),
  );
  const [maxOutputTokensText, setMaxOutputTokensText] = useState<string>(() =>
    String(newProviderConnectionInput('anthropic', locale).maxOutputTokens ?? ''),
  );
  const [temperatureText, setTemperatureText] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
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
    resolveDefaultTokenLimits('anthropic', 'anthropic-messages', providerFor('anthropic').model),
  );
  const modelNameEdited = useRef(false);

  useEffect(() => () => {
    generation.current += 1;
    fetchGeneration.current += 1;
  }, []);

  const provider = providerFor(input.provider);
  const effectiveFormat = input.apiFormat ?? provider.defaultApiFormat;
  const defaultLimits = resolveDefaultTokenLimits(input.provider, effectiveFormat, input.modelId);

  function resetAsyncState() {
    generation.current += 1;
    inFlight.current = null;
    setFailedSignature(null);
    setResult(null);
    setOperation('idle');
  }

  function resetFetchedModels() {
    fetchGeneration.current += 1;
    setFetchingModels(false);
    setFetchedModels([]);
    setFetchError(null);
    setFetchStatus(null);
  }

  function change(next: CreateProviderConnectionInput, clearFetched = false) {
    resetAsyncState();
    if (clearFetched) resetFetchedModels();
    setInput(next);
  }

  function applyAutoLimits(
    nextLimits: { contextWindow: number; maxOutputTokens: number },
    baseInput: CreateProviderConnectionInput,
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
    const nextDefaults = resolveDefaultTokenLimits(input.provider, effectiveFormat, nextModelId);
    const modelName = modelNameEdited.current ? input.modelName : nextModelId.trim();
    applyAutoLimits(nextDefaults, { ...input, modelId: nextModelId, modelName });
  }

  function selectFetchedModel(option: RemoteModelOption) {
    const presetDefaults = resolveDefaultTokenLimits(input.provider, effectiveFormat, option.id);
    const nextCtx = option.contextWindow ?? presetDefaults.contextWindow;
    const rawOut = option.maxOutputTokens ?? presetDefaults.maxOutputTokens;
    const nextOut = Math.min(rawOut, nextCtx);
    const nextName = modelNameEdited.current ? input.modelName : option.displayName || option.id;
    applyAutoLimits(
      { contextWindow: nextCtx, maxOutputTokens: nextOut },
      { ...input, modelId: option.id, modelName: nextName },
    );
  }

  function changeProvider(nextProviderId: CreateProviderConnectionInput['provider']) {
    const base = newProviderConnectionInput(nextProviderId, locale);
    const nextLimits = resolveDefaultTokenLimits(nextProviderId, base.apiFormat, base.modelId);
    autoLimitsRef.current = nextLimits;
    modelNameEdited.current = false;
    resetAsyncState();
    resetFetchedModels();
    setInput(base);
    setContextWindowText(String(base.contextWindow ?? ''));
    setMaxOutputTokensText(String(base.maxOutputTokens ?? ''));
    setTemperatureText('');
  }

  function changeApiFormat(nextFormat: ApiFormatId) {
    const nextDefaults = resolveDefaultTokenLimits(input.provider, nextFormat, input.modelId);
    resetFetchedModels();
    applyAutoLimits(nextDefaults, { ...input, apiFormat: nextFormat });
  }

  async function handleFetchModels() {
    if (!listModels || fetchingModels || operation === 'saving') return;
    const issue = validateProviderCredentials(input, locale);
    if (issue) return reportIssue(issue);
    const version = ++fetchGeneration.current;
    setFetchingModels(true);
    setFetchError(null);
    setFetchStatus(null);
    try {
      const models = await listModels({
        kind: 'newConnection',
        provider: input.provider,
        baseUrl: provider.needsUrl ? input.baseUrl.trim() : '',
        apiKey: provider.needsKey ? input.apiKey.trim() : '',
        apiFormat: effectiveFormat,
        locale,
      });
      if (fetchGeneration.current !== version) return;
      setFetchedModels(models);
      setFetchStatus(models.length > 0 ? null : t.modelForm.fetchedModelsEmpty);
    } catch (err) {
      if (fetchGeneration.current !== version) return;
      setFetchError(sanitizeModelError(err, [input.apiKey], t.modelForm.fetchModelsErrorFallback));
    } finally {
      if (fetchGeneration.current === version) setFetchingModels(false);
    }
  }

  const currentSignature = JSON.stringify([
    input.provider,
    input.baseUrl.trim(),
    input.apiKey.trim(),
    input.modelId.trim(),
    effectiveFormat,
    contextWindowText.trim(),
    maxOutputTokensText.trim(),
    temperatureText.trim(),
  ]);

  async function submit(kind: 'testing' | 'saving') {
    if (inFlight.current !== null) return;
    const candidate: CreateProviderConnectionInput = {
      ...input,
      contextWindow: parseTokenLimit(contextWindowText, defaultLimits.contextWindow),
      maxOutputTokens: parseTokenLimit(maxOutputTokensText, defaultLimits.maxOutputTokens),
      temperature: parseModelTemperature(temperatureText),
      ...(keepActiveModel ? { keepActiveModel: true } : {}),
      locale,
    };
    const issue = validateCreateProviderConnection(candidate, locale);
    if (issue) return reportIssue(issue);
    const normalized = normalizeCreateProviderConnection(candidate, locale);
    const version = ++generation.current;
    inFlight.current = version;
    setResult(null);

    try {
      if (kind === 'testing') {
        setOperation('testing');
        const summary = await test({
          kind: 'newConnection',
          provider: normalized.provider,
          baseUrl: normalized.baseUrl,
          apiKey: normalized.apiKey,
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
      const reply = await create(normalized);
      if (generation.current === version) {
        onCreated(reply);
      }
    } catch (err) {
      if (generation.current === version) {
        if (kind === 'testing') setFailedSignature(currentSignature);
        const fallback = kind === 'testing' ? t.modelForm.testErrorFallback : t.modelForm.saveErrorFallback;
        setResult({ ok: false, text: sanitizeModelError(err, [input.apiKey], fallback) });
      }
    } finally {
      if (inFlight.current === version) inFlight.current = null;
      if (generation.current === version) setOperation('idle');
    }
  }

  const submitLabel = failedSignature === currentSignature
    ? t.modelForm.saveAnyway
    : keepActiveModel
      ? t.modelForm.saveModel
      : t.modelForm.saveAndUse;

  return (
    <Overlay
      title={t.modelForm.addProviderTitle}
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
        data-form-mode="create-provider"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit('saving');
        }}
      >
        <div className="model-form-body scroll-area">
          <FieldSet>
            <FieldLegend>{t.modelForm.providerLegend}</FieldLegend>
            <RadioGroup className="provider-grid" aria-label={t.modelForm.providerLegend}
              value={input.provider} onValueChange={changeProvider} disabled={operation === 'saving'}>
              {providers.map((item) => (
                <RadioGroupItem key={item.id} value={item.id} title={t.providers[item.id]}>
                  <span className="truncate">{t.providers[item.id]}</span>
                </RadioGroupItem>
              ))}
            </RadioGroup>
          </FieldSet>

          <div className="form-section-label">{t.modelForm.connectionSectionHeading}</div>
          <FieldLabel>
            {t.modelForm.connectionNameLabel}
            <Input
              data-field="connection-name"
              data-autofocus=""
              disabled={operation === 'saving'}
              value={input.connectionName}
              onChange={(event) => setInput({ ...input, connectionName: event.target.value })}
              placeholder={input.provider === 'custom' ? t.providers.custom : t.modelForm.connectionNamePlaceholder}
            />
          </FieldLabel>
          {provider.needsUrl && (
            <FieldLabel>
              {t.modelForm.baseUrlLabel}
              <Input
                className="mono"
                data-field="base-url"
                aria-invalid={result?.field === 'base-url' || undefined}
                disabled={operation === 'saving'}
                value={input.baseUrl}
                onChange={(event) => change({ ...input, baseUrl: event.target.value }, true)}
                placeholder={provider.url}
                required
              />
            </FieldLabel>
          )}
          {provider.needsKey && (
            <Field>
              <div className="label-row api-key-label-row">
                <FieldLabel htmlFor={apiKeyInputId}>API Key</FieldLabel>
                <HelpTip align="start" label={t.modelForm.apiKeyTipLabel} text={t.modelForm.apiKeyTipText} />
              </div>
              <Input
                id={apiKeyInputId}
                className="mono"
                data-field="api-key"
                aria-invalid={result?.field === 'api-key' || undefined}
                disabled={operation === 'saving'}
                type="password"
                value={input.apiKey}
                onChange={(event) => change({ ...input, apiKey: event.target.value }, true)}
                autoComplete="off"
                spellCheck={false}
                placeholder={t.modelForm.apiKeyEnterPlaceholder}
                required
              />
            </Field>
          )}

          <div className="form-section-label">{t.modelForm.firstModelSectionHeading}</div>
          <ModelIdField
            value={input.modelId}
            invalid={result?.field === 'model-id'}
            placeholder={provider.model}
            disabled={operation === 'saving'}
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
              value={input.modelName}
              onChange={(event) => {
                modelNameEdited.current = true;
                setInput({ ...input, modelName: event.target.value });
              }}
              placeholder={input.provider === 'custom' ? t.modelForm.customModelNamePlaceholder : t.modelForm.displayNamePlaceholder}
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
