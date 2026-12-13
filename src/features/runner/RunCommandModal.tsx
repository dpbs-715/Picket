import { useId, useMemo, useRef, useState } from 'react';
import {
  RUN_COMMAND_LIMITS,
  normalizeRunCwd,
  normalizeRunGroup,
  normalizeRunIcon,
  sanitizeRunCommandConfig,
  type RunCommandConfig,
  type RunCommandIconId,
} from '../../../shared/run-protocol';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/controls';
import { Overlay } from '../../ui/Overlay';
import { Alert } from '../../ui/shadcn/alert';
import { Button } from '../../ui/shadcn/button';
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from '../../ui/shadcn/combobox';
import { Field, FieldLabel } from '../../ui/shadcn/field';
import { Input } from '../../ui/shadcn/input';
import { RadioGroup, RadioGroupItem } from '../../ui/shadcn/radio-group';
import { Textarea } from '../../ui/shadcn/textarea';
import { ButtonTooltip } from '../../ui/shadcn/tooltip';
import { RunCommandIcon } from './RunCommandIcon';
import { RunDeleteConfirmation } from './RunDeleteConfirmation';
import { formatRunEnvEntries, parseRunEnvText } from './runEnv';
import { RUN_ICON_IDS, inferRunCommandIcon } from './runIcon';

interface Props {
  repositoryName: string;
  existingCommands: RunCommandConfig[];
  initialCommand?: RunCommandConfig;
  runningCount?: number;
  covered?: boolean;
  onClose(): void;
  onSave(command: RunCommandConfig): void;
  onDelete?(commandId: string): void | Promise<void>;
}

export function RunCommandModal(props: Props) {
  const { t } = useI18n();
  const groupInputId = useId();
  const isEditing = Boolean(props.initialCommand);
  const runningCount = props.runningCount ?? 0;
  const [label, setLabel] = useState(props.initialCommand?.label ?? '');
  const [group, setGroup] = useState(props.initialCommand?.group ?? '');
  const [groupSuggestionsOpen, setGroupSuggestionsOpen] = useState(false);
  const [command, setCommand] = useState(props.initialCommand?.command ?? '');
  const [cwd, setCwd] = useState(props.initialCommand?.cwd ?? '');
  const [selectedIcon, setSelectedIcon] = useState<'auto' | RunCommandIconId>(
    () => normalizeRunIcon(props.initialCommand?.icon) ?? 'auto',
  );
  const [envText, setEnvText] = useState(() => formatRunEnvEntries(props.initialCommand?.env));
  const [error, setError] = useState<string | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deleteInFlight = useRef(false);
  const deleteTrigger = useRef<HTMLButtonElement>(null);
  const showDeleteConfirmation = confirmDeleteOpen && (runningCount > 0 || deleting);

  const existingGroups = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const item of props.existingCommands) {
      const g = item.group?.trim();
      if (g && !seen.has(g)) {
        seen.add(g);
        list.push(g);
      }
    }
    return list;
  }, [props.existingCommands]);

  const hasGroupSuggestions = existingGroups.length > 0;
  const showGroupSuggestions = groupSuggestionsOpen && hasGroupSuggestions && !props.covered;
  const inferredIcon = inferRunCommandIcon(command, label);

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (showDeleteConfirmation || deleteInFlight.current) return;
    const cleanLabel = label.trim();
    const cleanCommand = command.replace(/\r\n/g, '\n').trim();
    if (!cleanLabel) {
      setError(t.run.validationLabelRequired);
      return;
    }
    if (!cleanCommand) {
      setError(t.run.validationCommandRequired);
      return;
    }
    if (cleanLabel.includes('\0') || cleanCommand.includes('\0')) {
      setError(t.run.validationInvalidCharacters);
      return;
    }
    if (!isEditing && props.existingCommands.length >= RUN_COMMAND_LIMITS.maxPerRepo) {
      setError(t.run.validationLimitReached);
      return;
    }
    const duplicate = props.existingCommands.some(
      (item) => item.id !== props.initialCommand?.id
        && item.label.trim().toLowerCase() === cleanLabel.toLowerCase(),
    );
    if (duplicate) {
      setError(t.run.validationDuplicateLabel);
      return;
    }
    let cleanGroup: string | undefined;
    try {
      cleanGroup = normalizeRunGroup(group);
    } catch {
      setError(t.run.validationInvalidGroup);
      return;
    }
    let cleanCwd: string | undefined;
    try {
      cleanCwd = normalizeRunCwd(cwd);
    } catch {
      setError(t.run.validationInvalidCwd);
      return;
    }
    const parsedEnv = parseRunEnvText(envText);
    if (!parsedEnv.ok) {
      setError(t.run.validationInvalidEnv);
      return;
    }

    const built = sanitizeRunCommandConfig({
      id: props.initialCommand?.id ?? `run-${crypto.randomUUID().slice(0, 12)}`,
      label: cleanLabel,
      command: cleanCommand,
      ...(cleanCwd ? { cwd: cleanCwd } : {}),
      ...(cleanGroup ? { group: cleanGroup } : {}),
      ...(selectedIcon !== 'auto' ? { icon: selectedIcon } : {}),
      ...(parsedEnv.entries.length ? { env: parsedEnv.entries } : {}),
    });
    setError(null);
    props.onSave(built);
  }

  async function performDelete() {
    if (!props.initialCommand || !props.onDelete || deleteInFlight.current) return;
    deleteInFlight.current = true;
    setDeleting(true);
    try {
      await props.onDelete(props.initialCommand.id);
    } finally {
      deleteInFlight.current = false;
      setDeleting(false);
    }
  }

  return (
    <Overlay
      title={isEditing ? t.run.modalEditTitle : t.run.modalNewTitle}
      covered={props.covered}
      closeDisabled={deleting}
      onClose={props.onClose}
    >
      <div className="custom-action-modal">
        <div className="custom-action-shell-head">
          <div className="custom-action-repo-meta">
            <Icon name="folder" />
            <span className="mono truncate">{props.repositoryName}</span>
          </div>
        </div>

        <form className="custom-action-form" onSubmit={handleSubmit} onChange={() => setError(null)}>
          <div className="custom-action-shell-body scroll-area">
            <FieldLabel className="form-field">
              <span>{t.run.labelField}</span>
              <Input
                data-autofocus
                maxLength={RUN_COMMAND_LIMITS.maxLabelChars}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={t.run.labelPlaceholder}
              />
            </FieldLabel>

            <Field>
              <FieldLabel htmlFor={groupInputId}>{t.run.groupField}</FieldLabel>
              <Combobox
                items={existingGroups}
                value={existingGroups.includes(group) ? group : null}
                inputValue={group}
                open={showGroupSuggestions}
                onInputValueChange={(name, { reason }) => {
                  // Closing the list must not reset a new, unlisted group name.
                  if (reason === 'input-change' || reason === 'item-press') {
                    setGroup(name);
                    setError(null);
                  }
                }}
                onOpenChange={(open, details) => {
                  if (open && !hasGroupSuggestions) details.cancel();
                  else setGroupSuggestionsOpen(open);
                }}
              >
                <ComboboxInput
                  id={groupInputId}
                  maxLength={RUN_COMMAND_LIMITS.maxGroupChars}
                  placeholder={t.run.groupPlaceholder}
                  triggerLabel={hasGroupSuggestions ? t.run.groupSuggestions : undefined}
                />
                <ComboboxContent>
                  <ComboboxEmpty>{t.run.groupNoMatches}</ComboboxEmpty>
                  <ComboboxList aria-label={t.run.groupField}>
                    {(name: string) => <ComboboxItem key={name} value={name}>{name}</ComboboxItem>}
                  </ComboboxList>
                </ComboboxContent>
              </Combobox>
            </Field>

            <FieldLabel className="form-field">
              <span>{t.run.commandField}</span>
              <Textarea
                className="mono"
                rows={3}
                maxLength={RUN_COMMAND_LIMITS.maxCommandChars}
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder={t.run.commandPlaceholder}
                spellCheck={false}
              />
            </FieldLabel>

            <RadioGroup className="form-field" aria-label={t.run.iconField}
              value={selectedIcon} onValueChange={setSelectedIcon}>
              <div className="run-icon-field-head">
                <span>{t.run.iconField}</span>
                <RadioGroupItem className="run-icon-auto-btn" value="auto">
                  <RunCommandIcon icon={inferredIcon} size="sm" />
                  <span>{t.run.iconAutoOption}</span>
                </RadioGroupItem>
              </div>
              <div className="run-icon-picker-grid">
                {RUN_ICON_IDS.map((iconId) => {
                  const title = t.run.iconLabels[iconId] ?? iconId;
                  return (
                    <ButtonTooltip key={iconId} text={title}>
                      <RadioGroupItem value={iconId} className="run-icon-picker-cell" aria-label={title}>
                        <RunCommandIcon icon={iconId} size="md" />
                      </RadioGroupItem>
                    </ButtonTooltip>
                  );
                })}
              </div>
            </RadioGroup>

            <FieldLabel className="form-field">
              <span>{t.run.cwdField}</span>
              <Input
                className="mono"
                maxLength={RUN_COMMAND_LIMITS.maxCwdChars}
                value={cwd}
                onChange={(e) => setCwd(e.target.value)}
                placeholder={t.run.cwdPlaceholder}
                spellCheck={false}
              />
            </FieldLabel>

            <FieldLabel className="form-field">
              <span>{t.run.envField}</span>
              <Textarea
                className="mono"
                rows={3}
                value={envText}
                onChange={(e) => setEnvText(e.target.value)}
                placeholder={t.run.envPlaceholder}
                spellCheck={false}
              />
            </FieldLabel>

            {showDeleteConfirmation && (
              <RunDeleteConfirmation runningCount={runningCount} deleting={deleting} returnFocus={deleteTrigger}
                onCancel={() => setConfirmDeleteOpen(false)} onConfirm={() => void performDelete()} />
            )}
          </div>

          <div className="overlay-footer">
            {error && <Alert className="form-result danger">{error}</Alert>}
            <div className="form-actions">
              {isEditing && props.onDelete && props.initialCommand ? (
                <Button
                  ref={deleteTrigger}
                  className="danger-action"
                  aria-haspopup={runningCount > 0 ? 'dialog' : undefined}
                  disabled={deleting}
                  onClick={() => {
                    if (runningCount > 0) {
                      setConfirmDeleteOpen(true);
                    } else {
                      void performDelete();
                    }
                  }}
                >
                  <Icon name="trash" />
                  <span>{t.run.deleteAction}</span>
                </Button>
              ) : <span />}
              <div className="row">
                <Button className="secondary" disabled={deleting} onClick={props.onClose}>
                  {t.common.cancel}
                </Button>
                <Button type="submit" className="primary" disabled={deleting}>
                  {t.run.saveButton}
                </Button>
              </div>
            </div>
          </div>
        </form>
      </div>
    </Overlay>
  );
}
