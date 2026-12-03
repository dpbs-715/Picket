import { useI18n } from '../../i18n';
import { useId } from 'react';
import { RotatingChevron } from '../../ui/controls';
import { AnimatedCollapsibleContent, Collapsible, CollapsibleTrigger } from '../../ui/shadcn/collapsible';
import { Field, FieldLabel } from '../../ui/shadcn/field';
import { Input } from '../../ui/shadcn/input';
import { Select, SelectContent, SelectItem, SelectTrigger } from '../../ui/shadcn/select';
import { apiFormats, type ApiFormatId } from './modelProviders';

interface ModelAdvancedFieldsProps {
  open: boolean;
  disabled: boolean;
  effectiveFormat: ApiFormatId;
  contextWindowText: string;
  maxOutputTokensText: string;
  defaultLimits: { contextWindow: number; maxOutputTokens: number };
  onOpenChange(open: boolean): void;
  onChangeApiFormat(format: ApiFormatId): void;
  onChangeContextWindow(value: string): void;
  onChangeMaxOutputTokens(value: string): void;
}

export function ModelAdvancedFields({
  open,
  disabled,
  effectiveFormat,
  contextWindowText,
  maxOutputTokensText,
  defaultLimits,
  onOpenChange,
  onChangeApiFormat,
  onChangeContextWindow,
  onChangeMaxOutputTokens,
}: ModelAdvancedFieldsProps) {
  const { t } = useI18n();
  const formatLabelId = useId();

  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="model-advanced">
      <CollapsibleTrigger className="advanced-toggle">
        <RotatingChevron open={open} />
        <span>{t.modelForm.advancedToggle}</span>
        <span className="muted small mono truncate">
          {t.apiFormats[effectiveFormat].short}
        </span>
      </CollapsibleTrigger>

      <AnimatedCollapsibleContent>
        <div className="advanced-fields">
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
