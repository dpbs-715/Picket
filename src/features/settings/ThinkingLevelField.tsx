import { MODEL_THINKING_LEVELS, type ModelThinkingLevel } from '../../../shared/model-protocol';
import { useI18n } from '../../i18n';
import { HelpTip } from '../../ui/controls';
import { Field } from '../../ui/shadcn/field';
import { ToggleGroup, ToggleGroupItem } from '../../ui/shadcn/toggle-group';

type Props = {
  scope: 'model';
  value: ModelThinkingLevel;
  disabled: boolean;
  onChange(level: ModelThinkingLevel): void;
} | {
  scope: 'action';
  value: ModelThinkingLevel | undefined;
  onChange(level: ModelThinkingLevel | undefined): void;
};

export function ThinkingLevelField(props: Props) {
  const { t } = useI18n();
  const copy = props.scope === 'action' ? t.actions : t.modelForm;
  return (
    <Field>
      <div className="label-row">
        <span>{copy.thinkingLevelLabel}</span>
        <HelpTip align="start" label={t.modelForm.thinkingLevelTipLabel} text={copy.thinkingLevelTipText} />
      </div>
      <ToggleGroup<ModelThinkingLevel | 'inherit'>
        sliding
        className="segmented-control"
        data-field="thinking-level"
        aria-label={copy.thinkingLevelLabel}
        disabled={props.scope === 'model' && props.disabled}
        value={props.value ?? 'inherit'}
        onValueChange={(level) => {
          if (level !== 'inherit') props.onChange(level);
          else if (props.scope === 'action') props.onChange(undefined);
        }}
      >
        {props.scope === 'action' && (
          <ToggleGroupItem value="inherit" data-thinking-option="inherit">{t.actions.followModel}</ToggleGroupItem>
        )}
        {MODEL_THINKING_LEVELS.map((level) => (
          <ToggleGroupItem key={level} value={level} data-thinking-option={level}>
            {t.modelForm.thinkingLevels[level]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </Field>
  );
}
