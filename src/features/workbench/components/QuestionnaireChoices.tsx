import type { ReactNode } from 'react';
import { Button } from '../../../ui/shadcn/button';
import { Checkbox } from '../../../ui/shadcn/checkbox';
import { FieldLabel } from '../../../ui/shadcn/field';
import { RadioGroup, RadioGroupIndicator, RadioGroupItem } from '../../../ui/shadcn/radio-group';

type QuestionnaireChoiceMode = 'quick' | 'single' | 'multiple';

export function QuestionnaireChoices({
  mode, className, label, selectedId, disabled, onChoose, children,
}: {
  mode: QuestionnaireChoiceMode;
  className: string;
  label: string;
  selectedId?: string;
  disabled?: boolean;
  onChoose(id: string): void;
  children: ReactNode;
}) {
  if (mode === 'single') {
    return (
      <RadioGroup<string | null> className={className} aria-label={label} disabled={disabled}
        value={selectedId ?? null} onValueChange={(id) => { if (id !== null) onChoose(id); }}>
        {children}
      </RadioGroup>
    );
  }
  return <div className={className} role="group" aria-label={label}>{children}</div>;
}

export function QuestionnaireChoice({
  mode, id, className, selected, disabled, pending, onChoose, children,
}: {
  mode: QuestionnaireChoiceMode;
  id: string;
  className: string;
  selected: boolean;
  disabled?: boolean;
  pending?: boolean;
  onChoose(id: string): void;
  children: ReactNode;
}) {
  if (mode === 'multiple') {
    return (
      <FieldLabel className={className} data-option-id={id}>
        <Checkbox checked={selected} disabled={disabled} onCheckedChange={() => onChoose(id)} />
        {children}
      </FieldLabel>
    );
  }
  if (mode === 'single') {
    return (
      <RadioGroupItem className={className} data-option-id={id} value={id}>
        <RadioGroupIndicator />
        {children}
      </RadioGroupItem>
    );
  }
  return (
    <Button className={className} data-option-id={id} disabled={disabled} aria-busy={pending || undefined}
      onClick={() => onChoose(id)}>
      {children}
    </Button>
  );
}
