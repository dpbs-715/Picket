import { useRef, type KeyboardEvent } from 'react';
import { RUN_COMMAND_LIMITS, type RunCommandIconId } from '../../../shared/run-protocol';
import { useI18n } from '../../i18n';
import { IconButton } from '../../ui/controls';
import { Badge } from '../../ui/shadcn/badge';
import { Button } from '../../ui/shadcn/button';
import { Checkbox } from '../../ui/shadcn/checkbox';
import { Input } from '../../ui/shadcn/input';
import { RunCommandIcon } from './RunCommandIcon';
import { resolveRunCommandIcon } from './runIcon';

export interface CandidateRow {
  key: string;
  label: string;
  command: string;
  cwd?: string;
  group?: string;
  icon?: RunCommandIconId;
  description: string;
  category: string;
  selected: boolean;
  alreadyAdded: boolean;
}

interface Props {
  row: CandidateRow;
  isEditing: boolean;
  onEdit(): void;
  onToggle(): void;
  onChange(field: 'label' | 'command', value: string): void;
  onFinish(action: 'commit' | 'revert'): void;
}

export function DiscoverRunCommandRow({ row, isEditing, onEdit, onToggle, onChange, onFinish }: Props) {
  const { t } = useI18n();
  const restoreFocus = useRef(false);

  function finish(action: 'commit' | 'revert') {
    restoreFocus.current = true;
    onFinish(action);
  }

  function onEditKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Escape' && !(event.key === 'Enter' && event.target instanceof HTMLInputElement)) return;
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    finish(event.key === 'Escape' ? 'revert' : 'commit');
  }

  const iconId = resolveRunCommandIcon(row.icon, row.command, row.label);
  const tooltip = row.description ? `${row.command}\n${row.description}` : row.command;

  if (isEditing) {
    return (
      <div className="run-discover-row is-editing" data-discover-editing={row.key} onKeyDown={onEditKeyDown}>
        <Checkbox
          className="file-checkbox"
          checked={row.selected}
          disabled={row.alreadyAdded}
          aria-label={row.label}
          onCheckedChange={onToggle}
        />
        <div className="run-discover-edit-box min-width-zero">
          <div className="run-discover-edit-head">
            <RunCommandIcon icon={iconId} size="sm" />
            <Input
              type="text"
              className="run-discover-edit-input"
              autoFocus
              aria-label={t.run.labelField}
              placeholder={t.run.labelPlaceholder}
              value={row.label}
              maxLength={RUN_COMMAND_LIMITS.maxLabelChars}
              onChange={(e) => onChange('label', e.target.value)}
            />
            <Button className="secondary compact" onClick={() => finish('commit')}>
              {t.run.discoverEditDone}
            </Button>
          </div>
          <Input
            type="text"
            className="run-discover-edit-input mono"
            aria-label={t.run.commandField}
            placeholder={t.run.commandPlaceholder}
            value={row.command}
            maxLength={RUN_COMMAND_LIMITS.maxCommandChars}
            onChange={(e) => onChange('command', e.target.value)}
            spellCheck={false}
          />
          {row.description && (
            <span className="muted small">{row.description}</span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`run-discover-row ${row.alreadyAdded ? 'is-added' : row.selected ? 'is-selected' : ''}`}>
      <Checkbox
        className="file-checkbox"
        checked={row.selected}
        disabled={row.alreadyAdded}
        aria-label={row.label}
        onCheckedChange={onToggle}
      />
      <RunCommandIcon icon={iconId} size="sm" />
      <Button
        className="run-discover-row-copy min-width-zero"
        disabled={row.alreadyAdded}
        title={tooltip}
        onClick={onToggle}
      >
        <span className="run-discover-row-top">
          <span className="run-discover-row-title truncate">{row.label}</span>
          {row.cwd && <Badge className="run-cwd-badge mono truncate" title={row.cwd}>{row.cwd}</Badge>}
          {row.alreadyAdded && (
            <Badge className="run-added-badge">{t.run.discoverAlreadyAdded}</Badge>
          )}
        </span>
        <span className="run-discover-row-cmd mono">{row.command}</span>
      </Button>
      {!row.alreadyAdded && (
        <IconButton
          ref={(button) => {
            if (button && restoreFocus.current) {
              restoreFocus.current = false;
              button.focus({ preventScroll: true });
            }
          }}
          icon="pencil"
          label={t.run.editAction}
          className="run-discover-edit-btn"
          onClick={onEdit}
        />
      )}
    </div>
  );
}
