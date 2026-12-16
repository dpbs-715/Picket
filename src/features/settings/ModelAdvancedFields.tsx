import { useId } from 'react';
import {
  DEFAULT_MODEL_THINKING_LEVEL,
  MODEL_THINKING_LEVELS,
  type ModelThinkingLevel,
} from '../../../shared/model-protocol';
import { useI18n } from '../../i18n';
import { HelpTip, RotatingChevron } from '../../ui/controls';
import { AnimatedCollapsibleContent, Collapsible, CollapsibleTrigger } from '../../ui/shadcn/collapsible';
import { Field, FieldLabel } from '../../ui/shadcn/field';
import { Input } from '../../ui/shadcn/input';
import { Select, SelectContent, SelectItem, SelectTrigger } from '../../ui/shadcn/select';
import { ToggleGroup, ToggleGroupItem } from '../../ui/shadcn/toggle-group';
import { apiFormats, type ApiFormatId, type ModelValidationIssue } from './modelProviders';

interface ModelAdvancedFieldsProps {
  open: boolean;
  invalidField?: ModelValidationIssue['field'];
  disabled: boolean;
  effectiveFormat: ApiFormatId;
  thinkingLevel?: ModelThinkingLevel;
  contextWindowText: string;
  maxOutputTokensText: string;
  defaultLimits: { contextWindow: number; maxOutputTokens: number };
  onOpenChange(open: boolean): void;
  onChangeApiFormat(format: ApiFormatId): void;
  onChangeThinkingLevel(level: ModelThinkingLevel): void;
  onChangeContextWindow(value: string): void;
  onChangeMaxOutputTokens(value: string): void;
}

export function ModelAdvancedFields({
  open,
  invalidField,
  disabled,
  effectiveFormat,
  thinkingLevel = DEFAULT_MODEL_THINKING_LEVEL,
  contextWindowText,
  maxOutputTokensText,
  defaultLimits,
  onOpenChange,
  onChangeApiFormat,
  onChangeThinkingLevel,
  onChangeContextWindow,
  onChangeMaxOutputTokens,
}: ModelAdvancedFieldsProps) {
  const { t } = useI18n();
  const formatLabelId = useId();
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
          <Field>
            <div className="label-row">
              <span>{t.modelForm.thinkingLevelLabel}</span>
              <HelpTip align="start" label={t.modelForm.thinkingLevelTipLabel} text={t.modelForm.thinkingLevelTipText} />
            </div>
            <ToggleGroup
              className="segmented-control"
              data-field="thinking-level"
              aria-label={t.modelForm.thinkingLevelLabel}
              disabled={disabled}
              value={thinkingLevel}
              onValueChange={onChangeThinkingLevel}
            >
              {MODEL_THINKING_LEVELS.map((level) => (
                <ToggleGroupItem key={level} value={level} data-thinking-option={level}>
                  {t.modelForm.thinkingLevels[level]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Field>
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
        </div>
      </AnimatedCollapsibleContent>
    </Collapsible>
  );
}
