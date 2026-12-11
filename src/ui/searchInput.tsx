import { useCallback, useRef, type ComponentProps, type RefCallback } from 'react';
import { Icon } from './icon';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from './shadcn/input-group';

type SearchInputProps = Pick<ComponentProps<'input'>, 'aria-controls' | 'maxLength' | 'onKeyDown' | 'spellCheck'> & {
  className?: string;
  label: string;
  clearLabel: string;
  value: string;
  inputRef?: RefCallback<HTMLInputElement>;
  onValueChange(value: string): void;
};

export function SearchInput({ className, label, clearLabel, value, inputRef, onValueChange, ...inputProps }: SearchInputProps) {
  const input = useRef<HTMLInputElement>(null);
  const assignInput = useCallback<RefCallback<HTMLInputElement>>((element) => {
    input.current = element;
    return inputRef?.(element);
  }, [inputRef]);
  return (
    <InputGroup className={className}>
      <InputGroupAddon><Icon name="search" /></InputGroupAddon>
      <InputGroupInput
        {...inputProps}
        ref={assignInput}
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
