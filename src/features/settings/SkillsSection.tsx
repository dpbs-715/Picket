import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { SkillCatalogItem, SkillsStateSnapshot } from '../../../shared/skills-protocol';
import { useI18n } from '../../i18n';
import { HelpTip, Icon } from '../../ui/controls';
import { Alert } from '../../ui/shadcn/alert';
import { Badge } from '../../ui/shadcn/badge';
import { Button } from '../../ui/shadcn/button';
import { Spinner } from '../../ui/shadcn/spinner';
import { Checkbox } from '../../ui/shadcn/checkbox';
import { FieldLabel } from '../../ui/shadcn/field';
import { Input } from '../../ui/shadcn/input';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/shadcn/tooltip';
import { SettingsConfirmation } from './SettingsConfirmation';

function formatSyncedTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

interface SkillsSectionProps {
  skills: SkillsStateSnapshot;
  skillsBusy?: 'sync' | 'toggle' | 'reset' | null;
  skillsError?: string;
  skillsNotice?: string;
  onSyncSkills?(sourceRepo?: string): Promise<boolean> | void;
  onToggleSkill?(name: string, enabled: boolean): void;
  onResetSkills?(): Promise<void>;
}

export function SkillsSection({
  skills,
  skillsBusy,
  skillsError,
  skillsNotice,
  onSyncSkills,
  onToggleSkill,
  onResetSkills,
}: SkillsSectionProps) {
  const { t } = useI18n();
  const [editingSkillSource, setEditingSkillSource] = useState(false);
  const [skillSourceDraft, setSkillSourceDraft] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const resetTrigger = useRef<HTMLButtonElement>(null);
  const editTrigger = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const isSkillsBusy = Boolean(skillsBusy);

  useLayoutEffect(() => {
    if (wasEditing.current && !editingSkillSource) editTrigger.current?.focus();
    wasEditing.current = editingSkillSource;
  }, [editingSkillSource]);

  async function triggerSyncSkills() {
    if (!onSyncSkills || isSkillsBusy) return;
    const requestedRepo = editingSkillSource
      ? (skillSourceDraft.trim() || skills.defaultSourceRepo)
      : skills.sourceRepo;
    const succeeded = await onSyncSkills(requestedRepo);
    if (succeeded !== false && editingSkillSource) {
      setEditingSkillSource(false);
    }
  }

  const syncButton = onSyncSkills && (
    <Button
      className="secondary compact"
      data-skills-sync
      disabled={isSkillsBusy}
      aria-busy={skillsBusy === 'sync'}
      onClick={() => void triggerSyncSkills()}
    >
      {skillsBusy === 'sync' ? <Spinner icon="refresh" /> : <Icon name="refresh" />}
      {skillsBusy === 'sync' ? t.settings.skills.syncingButton : t.settings.skills.syncButton}
    </Button>
  );

  return (
    <section id="settings-skills-section" className="settings-tab-section" data-skills-mode={skills.mode}>
      <div className="section-heading">
        <div className="row">
          <h2>{t.settings.skills.heading}</h2>
          <Badge className={`skills-mode-badge ${skills.mode === 'synced' ? 'is-synced' : ''}`}>
            {skills.mode === 'synced' ? t.settings.skills.modeSynced : t.settings.skills.modeBundled}
          </Badge>
          {skills.mode === 'bundled' && (
            <HelpTip label={t.settings.skills.bundledTipLabel} text={t.settings.skills.bundledReadonlyHint} />
          )}
        </div>
        {!editingSkillSource && syncButton}
      </div>

      <div className="skills-card">
        {!editingSkillSource ? (
          <div className="skills-source-row">
            <span className="skills-source-url mono truncate" title={skills.sourceRepo}>{skills.sourceRepo}</span>
            <Button
              className="skills-inline-link"
              ref={editTrigger}
              data-skills-edit-source
              disabled={isSkillsBusy}
              onClick={() => {
                setSkillSourceDraft(skills.sourceRepo);
                setEditingSkillSource(true);
              }}
            >
              {t.settings.skills.editSourceButton}
            </Button>
          </div>
        ) : (
          <div className="skills-source-editor">
            <Input
              type="url"
              className="mono skills-source-input"
              autoFocus
              data-skills-source-input
              aria-label={t.settings.skills.sourceRepoLabel}
              placeholder={t.settings.skills.sourceRepoPlaceholder}
              value={skillSourceDraft}
              disabled={isSkillsBusy}
              onChange={(event) => setSkillSourceDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  setEditingSkillSource(false);
                } else if (event.key === 'Enter') {
                  event.preventDefault();
                  void triggerSyncSkills();
                }
              }}
            />
            <div className="row skills-source-editor-actions">
              <Button
                className="skills-inline-link"
                disabled={isSkillsBusy || skillSourceDraft.trim() === skills.defaultSourceRepo}
                onClick={() => setSkillSourceDraft(skills.defaultSourceRepo)}
              >
                {t.settings.skills.resetSourceDefault}
              </Button>
              <Button
                className="skills-inline-link"
                disabled={isSkillsBusy}
                onClick={() => setEditingSkillSource(false)}
              >
                {t.settings.skills.cancelEditSource}
              </Button>
              {syncButton}
            </div>
          </div>
        )}

        {skills.mode === 'synced' && (
          <div className="skills-meta-row">
            <div className="row min-width-zero">
              {skills.sourceCommit && (
                <Badge className="mono skills-commit-badge" title={skills.sourceCommit}>
                  {skills.sourceCommit.slice(0, 7)}
                </Badge>
              )}
              {skills.syncedAt && (
                <span className="muted small truncate">{formatSyncedTimestamp(skills.syncedAt)}</span>
              )}
            </div>
            {onResetSkills && (
              <Button
                className="skills-inline-link skills-reset-link"
                data-skills-reset
                ref={resetTrigger}
                aria-haspopup="dialog"
                disabled={isSkillsBusy || editingSkillSource}
                onClick={() => setConfirmReset(true)}
              >
                {skillsBusy === 'reset' ? t.settings.skills.restoringButton : t.settings.skills.restoreBundledButton}
              </Button>
            )}
          </div>
        )}

        {confirmReset && skills.mode === 'synced' && onResetSkills && (
          <SettingsConfirmation
            kind="skills-reset"
            action={t.settings.skills.restoreBundledButton}
            description={t.settings.skills.restoreBundledConfirm}
            returnFocus={resetTrigger}
            onClose={() => setConfirmReset(false)}
            onConfirm={onResetSkills}
          />
        )}

        {skillsError && (
          <Alert render={<p />} className="help danger skills-feedback">{skillsError}</Alert>
        )}
        {!skillsError && skillsNotice && (
          <Alert render={<p />} className="help success skills-feedback" role="status">{skillsNotice}</Alert>
        )}
      </div>

      <div className="skills-catalog-list" data-skills-catalog>
        {skills.skills.map((skill) => (
          <SkillCatalogRow
            key={skill.name}
            skill={skill}
            disabled={Boolean(skill.unavailableReason) || skills.mode !== 'synced' || isSkillsBusy || !onToggleSkill}
            onToggle={onToggleSkill}
          />
        ))}
      </div>
    </section>
  );
}

function SkillCatalogRow({ skill, disabled, onToggle }: {
  skill: SkillCatalogItem;
  disabled: boolean;
  onToggle: SkillsSectionProps['onToggleSkill'];
}) {
  const { t } = useI18n();
  const descriptionId = useId();
  const isSyncedOverride = skill.source === 'synced' && skill.enabled;
  const badgeLabel = skill.unavailableReason ? t.settings.skills.badgeUnavailable
    : isSyncedOverride ? t.settings.skills.badgeSynced
    : skill.builtIn ? t.settings.skills.badgeBuiltIn : t.settings.skills.badgeCustom;
  const references = skill.referenceCount > 0 ? t.settings.skills.references(skill.referenceCount) : undefined;
  const description = skill.unavailableReason || skill.description || skill.name;
  return (
    <Tooltip>
      <TooltipTrigger
        render={<FieldLabel tabIndex={disabled ? 0 : undefined} />}
        className={`skill-catalog-row ${!skill.enabled ? 'is-disabled' : ''}`}
        data-skill-name={skill.name}
      >
        <Checkbox
          checked={skill.enabled}
          disabled={disabled}
          aria-describedby={descriptionId}
          onCheckedChange={(checked) => onToggle?.(skill.name, checked)}
        />
        <span className="skill-catalog-title-row min-width-zero">
          <span className="mono skill-catalog-name truncate">{skill.name}</span>
          {references && (
            <Badge className="muted mono skill-refs-badge">
              <span aria-hidden="true">{t.settings.skills.refsCount(skill.referenceCount)}</span>
              <span className="settings-sr-only">{references}</span>
            </Badge>
          )}
          <Badge className={`skill-origin-badge ${isSyncedOverride ? 'is-synced' : ''}`}>{badgeLabel}</Badge>
        </span>
      </TooltipTrigger>
      <span id={descriptionId} hidden>{description}</span>
      <TooltipContent>{description}{references && ` · ${references}`}</TooltipContent>
    </Tooltip>
  );
}
