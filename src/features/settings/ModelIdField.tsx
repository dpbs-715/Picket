import { useEffect, useId, useMemo, useState } from 'react';
import type { RemoteModelOption } from '../../../shared/model-protocol';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/controls';
import { Alert } from '../../ui/shadcn/alert';
import { Button } from '../../ui/shadcn/button';
import { Spinner } from '../../ui/shadcn/spinner';
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from '../../ui/shadcn/combobox';
import { Field, FieldLabel } from '../../ui/shadcn/field';
import { formatTokenCount, resolveModelPresetTokenLimits } from './modelProviders';

interface Props {
  value: string;
  placeholder: string;
  disabled?: boolean;
  autoFocus?: boolean;
  invalid?: boolean;
  fetchedModels: readonly RemoteModelOption[];
  fetching: boolean;
  fetchError?: string | null;
  fetchStatus?: string | null;
  canFetch: boolean;
  onValueChange(nextValue: string): void;
  onSelectModel(option: RemoteModelOption): void;
  onFetchModels(): void;
}

const modelId = (option: RemoteModelOption) => option.id;

export function ModelIdField({
  value,
  placeholder,
  disabled = false,
  autoFocus = false,
  invalid = false,
  fetchedModels,
  fetching,
  fetchError,
  fetchStatus,
  canFetch,
  onValueChange,
  onSelectModel,
  onFetchModels,
}: Props) {
  const { t } = useI18n();
  const inputId = useId();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [filterActive, setFilterActive] = useState(false);
  const hasSuggestions = fetchedModels.length > 0;

  useEffect(() => {
    setPickerOpen(fetchedModels.length > 0);
    setFilterActive(false);
  }, [fetchedModels]);

  const selected = fetchedModels.find((model) => model.id === value.trim()) ?? null;
  const query = filterActive ? value.trim().toLowerCase() : '';
  const visibleModels = useMemo(() => {
    if (!query || fetchedModels.some((model) => model.id.toLowerCase() === query)) return fetchedModels;
    return fetchedModels.filter((model) => (
      model.id.toLowerCase().includes(query) || model.displayName?.toLowerCase().includes(query)
    ));
  }, [fetchedModels, query]);

  return (
    <Field>
      <div className="label-row model-id-label-row">
        <FieldLabel htmlFor={inputId}>{t.modelForm.modelIdLabel}</FieldLabel>
        {canFetch && (
          <Button
            className="secondary compact model-fetch-button"
            data-action="fetch-models"
            disabled={disabled || fetching}
            onClick={onFetchModels}
          >
            {fetching ? <Spinner icon="refresh" /> : <Icon name="refresh" />}
            <span>
              {fetching
                ? t.modelForm.fetchingModels
                : hasSuggestions
                  ? t.modelForm.refreshModels
                  : t.modelForm.fetchModels}
            </span>
          </Button>
        )}
      </div>
      <Combobox
        items={fetchedModels}
        filteredItems={visibleModels}
        itemToStringLabel={modelId}
        itemToStringValue={modelId}
        value={selected}
        inputValue={value}
        open={pickerOpen && hasSuggestions && !disabled}
        disabled={disabled}
        autoHighlight
        onValueChange={(option, { reason }) => {
          if (option && reason === 'item-press') onSelectModel(option);
        }}
        onInputValueChange={(nextValue, { reason }) => {
          // Only typing edits the draft; picking an item also applies its metadata.
          if (reason !== 'input-change') return;
          onValueChange(nextValue);
          if (hasSuggestions) {
            setFilterActive(true);
            setPickerOpen(true);
          }
        }}
        onOpenChange={(open, details) => {
          if (open && !hasSuggestions) {
            details.cancel();
            return;
          }
          setPickerOpen(open);
          if (!open || details.reason === 'trigger-press') setFilterActive(false);
        }}
      >
        <ComboboxInput
          id={inputId}
          className="mono"
          data-field="model-id"
          data-autofocus={autoFocus ? '' : undefined}
          aria-invalid={invalid || undefined}
          onFocus={() => { if (hasSuggestions) setPickerOpen(true); }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && pickerOpen && visibleModels.length === 0) {
              event.preventDefault();
              setPickerOpen(false);
              setFilterActive(false);
            }
          }}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          required
          triggerLabel={hasSuggestions ? t.modelForm.toggleFetchedModels(fetchedModels.length) : undefined}
          triggerLeading={hasSuggestions ? <span className="mono small">{fetchedModels.length}</span> : undefined}
        />
        <ComboboxContent className="remote-model-picker">
          <ComboboxEmpty>{t.modelForm.noMatchingFetchedModels}</ComboboxEmpty>
          <ComboboxList aria-label={t.modelForm.fetchedModelsListLabel}>
            {(option: RemoteModelOption) => {
              const contextWindow = option.contextWindow ?? resolveModelPresetTokenLimits(option.id)?.contextWindow;
              return (
                <ComboboxItem key={option.id} value={option} data-remote-model={option.id}>
                  <div className="remote-model-copy">
                    <div className="remote-model-main">
                      <span className="mono truncate">{option.id}</span>
                      {option.displayName && <span className="muted small truncate">{option.displayName}</span>}
                    </div>
                    {contextWindow !== undefined && (
                      <span className="mono muted small remote-model-meta">{formatTokenCount(contextWindow)}</span>
                    )}
                  </div>
                </ComboboxItem>
              );
            }}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      {fetchError && <Alert render={<p />} className="danger small model-fetch-note">{fetchError}</Alert>}
      {!fetchError && fetchStatus && <p className="muted small model-fetch-note">{fetchStatus}</p>}
    </Field>
  );
}
