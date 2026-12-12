import { useState } from 'react';
import type { RunEnvEntry } from '../../../shared/run-protocol';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/controls';
import { Overlay } from '../../ui/Overlay';
import { Alert } from '../../ui/shadcn/alert';
import { Button } from '../../ui/shadcn/button';
import { FieldLabel } from '../../ui/shadcn/field';
import { Textarea } from '../../ui/shadcn/textarea';
import { appendRunEnvPreset, formatRunEnvEntries, parseRunEnvText } from './runEnv';

interface Props {
  repositoryName: string;
  initialEnv: RunEnvEntry[];
  covered?: boolean;
  onClose(): void;
  onSave(env: RunEnvEntry[]): void;
}

const SHARED_ENV_PRESETS: ReadonlyArray<{ key: string; value: string; label: string }> = [
  { key: 'JAVA_HOME', value: '', label: 'JAVA_HOME' },
  { key: 'SPRING_PROFILES_ACTIVE', value: 'dev', label: 'SPRING_PROFILES_ACTIVE=dev' },
  { key: 'MAVEN_OPTS', value: '-Xmx1024m', label: 'MAVEN_OPTS=-Xmx1024m' },
];

export function RunSharedEnvModal(props: Props) {
  const { t } = useI18n();
  const [envText, setEnvText] = useState(() => formatRunEnvEntries(props.initialEnv));
  const [error, setError] = useState<string | null>(null);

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
              {SHARED_ENV_PRESETS.map((preset) => (
                <Button
                  key={preset.key}
                  className="secondary compact mono run-env-preset-chip"
                  onClick={() => {
                    setEnvText((prev) => appendRunEnvPreset(prev, preset.key, preset.value));
                    setError(null);
                  }}
                >
                  + {preset.label}
                </Button>
              ))}
            </div>

            <FieldLabel className="form-field">
              <span>{t.run.sharedEnvField}</span>
              <Textarea
                data-autofocus
                className="mono"
                rows={7}
                value={envText}
                onChange={(e) => setEnvText(e.target.value)}
                placeholder={t.run.sharedEnvPlaceholder}
                spellCheck={false}
              />
            </FieldLabel>

            {error && <Alert render={<p />} className="error-text small">{error}</Alert>}
          </div>

          <div className="overlay-footer">
            <div className="form-actions">
              {envText.trim().length > 0 ? (
                <Button
                  className="secondary"
                  onClick={() => {
                    setEnvText('');
                    setError(null);
                  }}
                >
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
