import { useState } from 'react';
import type { RunEnvEntry } from '../../../shared/run-protocol';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/controls';
import { Overlay } from '../../ui/Overlay';
import { Alert } from '../../ui/shadcn/alert';
import { Button } from '../../ui/shadcn/button';
import { FieldLabel } from '../../ui/shadcn/field';
import { Textarea } from '../../ui/shadcn/textarea';
import { appendRunEnvPreset, formatRunEnvEntries, parseRunEnvText, runEnvKeys } from './runEnv';

interface Props {
  repositoryName: string;
  initialEnv: RunEnvEntry[];
  covered?: boolean;
  onClose(): void;
  onSave(env: RunEnvEntry[]): void;
}

const SHARED_ENV_PRESETS: readonly RunEnvEntry[] = [
  { key: 'PORT', value: '3000' },
  { key: 'LOG_LEVEL', value: 'debug' },
  { key: 'JAVA_HOME', value: '' },
  { key: 'SPRING_PROFILES_ACTIVE', value: 'dev' },
  { key: 'MAVEN_OPTS', value: '-Xmx1024m' },
];

export function RunSharedEnvModal(props: Props) {
  const { t } = useI18n();
  const [envText, setEnvText] = useState(() => formatRunEnvEntries(props.initialEnv));
  const [error, setError] = useState<string | null>(null);

  const presentKeys = runEnvKeys(envText);

  function updateEnv(text: string) {
    setEnvText(text);
    setError(null);
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const parsed = parseRunEnvText(envText);
    if (!parsed.ok) {
      setError(t.run.validationInvalidEnv);
      return;
    }
    setError(null);
    props.onSave(parsed.entries);
  }

  return (
    <Overlay
      title={t.run.sharedEnvModalTitle}
      covered={props.covered}
      onClose={props.onClose}
    >
      <div className="custom-action-modal">
        <div className="custom-action-shell-head">
          <div className="custom-action-repo-meta">
            <Icon name="folder" />
            <span className="mono truncate">{props.repositoryName}</span>
          </div>
        </div>

        <form className="custom-action-form" onSubmit={handleSubmit}>
          <div className="custom-action-shell-body scroll-area">
            <p className="muted small run-shared-env-note">
              {t.run.sharedEnvDescription}
            </p>

            <div className="run-env-presets" role="group" aria-label={t.run.sharedEnvPresetsLabel}>
              {SHARED_ENV_PRESETS.map(({ key, value }) => {
                const present = presentKeys.has(key);
                return (
                  <Button
                    key={key}
                    className="secondary compact mono run-env-preset-chip"
                    disabled={present}
                    onClick={() => updateEnv(appendRunEnvPreset(envText, key, value))}
                  >
                    {present ? `✓ ${key}` : `+ ${key}${value ? `=${value}` : ''}`}
                  </Button>
                );
              })}
            </div>

            <FieldLabel className="form-field">
              <span>{t.run.sharedEnvField}</span>
              <Textarea
                data-autofocus
                className="mono"
                rows={7}
                value={envText}
                onChange={(e) => updateEnv(e.target.value)}
                placeholder={t.run.sharedEnvPlaceholder}
                spellCheck={false}
              />
            </FieldLabel>
          </div>

          <div className="overlay-footer">
            {error && <Alert className="form-result danger">{error}</Alert>}
            <div className="form-actions">
              {envText.trim().length > 0 ? (
                <Button className="secondary" onClick={() => updateEnv('')}>
                  {t.run.sharedEnvClearButton}
                </Button>
              ) : <span />}
              <div className="row">
                <Button className="secondary" onClick={props.onClose}>
                  {t.common.cancel}
                </Button>
                <Button type="submit" className="primary">
                  {t.run.sharedEnvSaveButton}
                </Button>
              </div>
            </div>
          </div>
        </form>
      </div>
    </Overlay>
  );
}
