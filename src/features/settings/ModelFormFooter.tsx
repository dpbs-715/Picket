import { useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import { MOTION_DURATION, MOTION_EASE, m, useInstantMotion } from '../../ui/motion';
import { Alert } from '../../ui/shadcn/alert';
import { Button } from '../../ui/shadcn/button';
import { Spinner } from '../../ui/shadcn/spinner';
import type { ModelValidationIssue } from './modelProviders';

interface ModelFormResult {
  ok: boolean;
  text: string;
  field?: ModelValidationIssue['field'];
}

export function useModelFormFeedback(setAdvancedOpen: (open: boolean) => void) {
  const formRef = useRef<HTMLFormElement>(null);
  const [result, setResult] = useState<ModelFormResult | null>(null);

  function reportIssue(issue: ModelValidationIssue) {
    if (issue.field === 'context-window' || issue.field === 'max-output-tokens' || issue.field === 'temperature') {
      setAdvancedOpen(true);
    }
    setResult({ ok: false, ...issue });
  }

  useLayoutEffect(() => {
    // Advanced inputs only mount once their panel has opened.
    if (result?.field) formRef.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus();
  }, [result]);

  return { formRef, result, setResult, reportIssue };
}

interface ModelFormFooterProps {
  operation: 'idle' | 'testing' | 'saving';
  result: ModelFormResult | null;
  submitLabel: string;
  canTest?: boolean;
  onTest(): void;
  onCancel(): void;
}

export function ModelFormFooter({ operation, result, submitLabel, canTest = true, onTest, onCancel }: ModelFormFooterProps) {
  const { t } = useI18n();
  const instantMotion = useInstantMotion();
  return (
    <div className="overlay-footer">
      {result && (
        <Alert
          key={result.text}
          role={result.ok ? 'status' : 'alert'}
          className={`form-result ${result.ok ? 'success' : 'danger'}`}
          render={<m.p
            initial={instantMotion ? false : { opacity: 0, y: 3 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE }}
          />}
        >
          {result.text}
        </Alert>
      )}
      <div className="form-actions">
        <Button className="secondary" disabled={operation !== 'idle' || !canTest} onClick={onTest}>
          {operation === 'testing' && <Spinner icon="refresh" />}
          {operation === 'testing' ? t.modelForm.testing : t.modelForm.testConnection}
        </Button>
        <div className="row">
          <Button className="secondary" disabled={operation === 'saving'} onClick={onCancel}>{t.common.cancel}</Button>
          <Button type="submit" className="primary" disabled={operation !== 'idle'} aria-busy={operation === 'saving'}>
            {operation === 'saving' ? t.modelForm.saving : submitLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
