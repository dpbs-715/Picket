import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { RUN_COMMAND_LIMITS } from '../../../shared/run-protocol';
import { useI18n } from '../../i18n';
import { IconButton, RotatingChevron } from '../../ui/controls';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../ui/shadcn/collapsible';
import { Badge } from '../../ui/shadcn/badge';
import { Button } from '../../ui/shadcn/button';
import { Checkbox } from '../../ui/shadcn/checkbox';
import { Input } from '../../ui/shadcn/input';
import { RunCommandIcon } from './RunCommandIcon';
import { resolveRunCommandIcon } from './runIcon';
import { serviceSelectable, type CandidateRow, type DiscoveryService } from './discoveryRows';
import './discoveryProfiles.css';

export function DiscoverSpringService({ service, children, onToggle }: {
  service: DiscoveryService;
  children: ReactNode;
  onToggle(): void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const base = service.choices[0];
  const selected = service.choices.filter((choice) => choice.selected);
  const names = selected.map((choice) => choice.profile ?? t.run.discoverProjectDefault);
  const allAdded = service.choices.every((choice) => choice.alreadyAdded);
  const summary = allAdded ? t.run.discoverAlreadyAdded : names.length > 1
    ? t.run.discoverProfileCount(names.length) : names[0] ?? t.run.discoverProfiles;
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="run-discover-service">
      <div className={`run-discover-row${allAdded ? ' is-added' : ''}`}>
        <Checkbox className="file-checkbox" aria-label={base.label} checked={selected.length > 0}
          disabled={!serviceSelectable(service)} onCheckedChange={onToggle} />
        <RunCommandIcon icon={resolveRunCommandIcon(base.icon, base.command, base.label)} size="sm" />
        <CollapsibleTrigger className="run-discover-row-copy min-width-zero" data-profile-toggle={base.label}
          title={selected.map((choice) => choice.command).join('\n') || base.command}>
          <span className="run-discover-row-top">
            <RotatingChevron open={open} direction="right-down" />
            <span className="run-discover-row-title truncate">{base.label}</span>
            {base.cwd && <Badge className="run-cwd-badge mono truncate">{base.cwd}</Badge>}
            <Badge className="run-profile-summary truncate" title={names.join(', ')}>{summary}</Badge>
          </span>
          <span className="run-discover-row-cmd mono">{selected.length === 1 ? selected[0].command : base.command}</span>
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent className="run-profile-choices">{children}</CollapsibleContent>
    </Collapsible>
  );
}

interface Props {
  row: CandidateRow;
  optionLabel?: string;
  isEditing: boolean;
  onEdit(): void;
  onToggle(): void;
  onChange(field: 'label' | 'command', value: string): void;
  onFinish(action: 'commit' | 'revert'): void;
}

export function DiscoverRunCommandRow({ row, optionLabel, isEditing, onEdit, onToggle, onChange, onFinish }: Props) {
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
  const checkLabel = optionLabel ? `${row.label} · ${optionLabel}` : row.label;

  if (isEditing) {
    return (
      <div className="run-discover-row is-editing" data-discover-editing={row.key} onKeyDown={onEditKeyDown}>
        <Checkbox
          className="file-checkbox"
          checked={row.selected}
          disabled={row.alreadyAdded}
          aria-label={checkLabel}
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
    <div className={`run-discover-row ${row.alreadyAdded ? 'is-added' : row.selected ? 'is-selected' : ''}`}
      data-profile-choice={optionLabel}>
      <Checkbox
        className="file-checkbox"
        checked={row.selected}
        disabled={row.alreadyAdded}
        aria-label={checkLabel}
        onCheckedChange={onToggle}
      />
      {!optionLabel && <RunCommandIcon icon={iconId} size="sm" />}
      <Button
        className="run-discover-row-copy min-width-zero"
        disabled={row.alreadyAdded}
        title={tooltip}
        onClick={onToggle}
      >
        <span className="run-discover-row-top">
          <span className="run-discover-row-title truncate">{optionLabel ?? row.label}</span>
          {!optionLabel && row.cwd && <Badge className="run-cwd-badge mono truncate" title={row.cwd}>{row.cwd}</Badge>}
          {row.alreadyAdded && (
            <Badge className="run-added-badge">{t.run.discoverAlreadyAdded}</Badge>
          )}
        </span>
        {!optionLabel && <span className="run-discover-row-cmd mono">{row.command}</span>}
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
