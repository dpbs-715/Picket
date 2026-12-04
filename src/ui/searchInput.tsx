import { useRef, type ComponentProps } from 'react';
import { Icon } from './icon';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from './shadcn/input-group';

type SearchInputProps = Pick<ComponentProps<'input'>, 'maxLength' | 'spellCheck'> & {
  className?: string;
  label: string;
  clearLabel: string;
  value: string;
  onValueChange(value: string): void;
};

export function SearchInput({ className, label, clearLabel, value, onValueChange, ...inputProps }: SearchInputProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <InputGroup className={className}>
      <InputGroupAddon><Icon name="search" /></InputGroupAddon>
      <InputGroupInput
        {...inputProps}
        ref={input}
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(event) => onValueChange(event.currentTarget.value)}
      />
      {value && (
        <InputGroupAddon align="inline-end">
          <InputGroupButton aria-label={clearLabel} tooltip={clearLabel} onClick={() => {
            input.current?.focus({ preventScroll: true });
            onValueChange('');
          }}>
            <Icon name="close" />
          </InputGroupButton>
        </InputGroupAddon>
      )}
    </InputGroup>
  );
}
