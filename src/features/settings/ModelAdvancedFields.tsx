import { useId } from 'react';
import { DEFAULT_MODEL_THINKING_LEVEL, type ModelThinkingLevel } from '../../../shared/model-protocol';
import { useI18n } from '../../i18n';
import { HelpTip, RotatingChevron } from '../../ui/controls';
import { AnimatedCollapsibleContent, Collapsible, CollapsibleTrigger } from '../../ui/shadcn/collapsible';
import { Field, FieldLabel } from '../../ui/shadcn/field';
import { Input } from '../../ui/shadcn/input';
import { Select, SelectContent, SelectItem, SelectTrigger } from '../../ui/shadcn/select';
import { apiFormats, type ApiFormatId, type ModelValidationIssue } from './modelProviders';
import { ThinkingLevelField } from './ThinkingLevelField';

interface ModelAdvancedFieldsProps {
  open: boolean;
  invalidField?: ModelValidationIssue['field'];
  disabled: boolean;
  effectiveFormat: ApiFormatId;
  thinkingLevel?: ModelThinkingLevel;
  contextWindowText: string;
  maxOutputTokensText: string;
  temperatureText: string;
  defaultLimits: { contextWindow: number; maxOutputTokens: number };
  onOpenChange(open: boolean): void;
  onChangeApiFormat(format: ApiFormatId): void;
  onChangeThinkingLevel(level: ModelThinkingLevel): void;
  onChangeContextWindow(value: string): void;
  onChangeMaxOutputTokens(value: string): void;
  onChangeTemperature(value: string): void;
}

export function ModelAdvancedFields({
  open,
  invalidField,
  disabled,
  effectiveFormat,
  thinkingLevel = DEFAULT_MODEL_THINKING_LEVEL,
  contextWindowText,
  maxOutputTokensText,
  temperatureText,
  defaultLimits,
  onOpenChange,
  onChangeApiFormat,
  onChangeThinkingLevel,
  onChangeContextWindow,
  onChangeMaxOutputTokens,
  onChangeTemperature,
}: ModelAdvancedFieldsProps) {
  const { t } = useI18n();
  const formatLabelId = useId();
  const temperatureId = useId();
  const thinkingSummary = thinkingLevel !== 'off'
    ? `${t.apiFormats[effectiveFormat].short} · ${t.modelForm.thinkingMeta(t.modelForm.thinkingLevels[thinkingLevel])}`
    : t.apiFormats[effectiveFormat].short;

  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="model-advanced">
      <CollapsibleTrigger className="advanced-toggle">
        <RotatingChevron open={open} />
        <span>{t.modelForm.advancedToggle}</span>
        <span className="muted small mono truncate">
          {thinkingSummary}
        </span>
      </CollapsibleTrigger>

      <AnimatedCollapsibleContent>
        <div className="advanced-fields">
          <ThinkingLevelField scope="model" value={thinkingLevel} disabled={disabled} onChange={onChangeThinkingLevel} />
          <Field>
            <span id={formatLabelId}>{t.modelForm.apiFormatLabel}</span>
            <Select<ApiFormatId>
              disabled={disabled}
              modal={false}
              value={effectiveFormat}
              onValueChange={(format) => { if (format !== null) onChangeApiFormat(format); }}
            >
              <SelectTrigger aria-labelledby={formatLabelId} data-field="api-format">
                {t.apiFormats[effectiveFormat].label}
              </SelectTrigger>
              <SelectContent aria-labelledby={formatLabelId}>
                {apiFormats.map(({ id }) => (
                  <SelectItem key={id} value={id} data-format={id}>{t.apiFormats[id].label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <div className="model-token-grid">
            <FieldLabel>
              <span>{t.modelForm.contextWindowLabel}</span>
              <Input
                className="mono"
                data-field="context-window"
                aria-invalid={invalidField === 'context-window' || undefined}
                aria-label={t.modelForm.contextWindowLabel}
                inputMode="numeric"
                disabled={disabled}
                value={contextWindowText}
                onChange={(event) => onChangeContextWindow(event.target.value)}
                placeholder={t.modelForm.defaultPlaceholder(defaultLimits.contextWindow)}
              />
            </FieldLabel>
            <FieldLabel>
              <span>{t.modelForm.maxOutputTokensLabel}</span>
              <Input
                className="mono"
                data-field="max-output-tokens"
                aria-invalid={invalidField === 'max-output-tokens' || undefined}
                aria-label={t.modelForm.maxOutputTokensLabel}
                inputMode="numeric"
                disabled={disabled}
                value={maxOutputTokensText}
                onChange={(event) => onChangeMaxOutputTokens(event.target.value)}
                placeholder={t.modelForm.defaultPlaceholder(defaultLimits.maxOutputTokens)}
              />
            </FieldLabel>
          </div>
          <Field>
            <div className="label-row">
              <FieldLabel htmlFor={temperatureId}>{t.modelForm.temperatureLabel}</FieldLabel>
              <HelpTip align="start" label={t.modelForm.temperatureTipLabel} text={t.modelForm.temperatureTipText} />
            </div>
            <Input
              id={temperatureId}
              className="mono"
              data-field="temperature"
              aria-invalid={invalidField === 'temperature' || undefined}
              inputMode="decimal"
              disabled={disabled}
              value={temperatureText}
              onChange={(event) => onChangeTemperature(event.target.value)}
              placeholder={t.modelForm.temperaturePlaceholder}
            />
          </Field>
        </div>
      </AnimatedCollapsibleContent>
    </Collapsible>
  );
}
