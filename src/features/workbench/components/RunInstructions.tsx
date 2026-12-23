import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../../../i18n';
import { Icon } from '../../../ui/controls';
import { Button } from '../../../ui/shadcn/button';
import { MessageCopyButton } from './MessageBlocks';

export function RunInstructions({ text, onReuse }: { text: string; onReuse?: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const body = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);

  useLayoutEffect(() => {
    const el = body.current;
    if (!el || expanded) return;
    const measure = () => setOverflow(el.scrollHeight > el.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, expanded]);

  return (
    <section className="run-instructions" aria-label={t.commit.promptLabel}>
      <div className="run-instructions-head">
        <Icon name="promptNote" />
        <span>{t.commit.promptLabel}</span>
        {onReuse && <Button className="d2-skipped-toggle" onClick={onReuse}>{t.commit.reusePrompt}</Button>}
        <MessageCopyButton content={text} failureLabel={t.commit.copyPromptFailed} />
        {overflow && (
          <Button className="d2-ibtn" aria-expanded={expanded} aria-controls={id}
            aria-label={expanded ? t.commit.collapsePrompt : t.commit.expandPrompt}
            onClick={() => setExpanded(!expanded)}>
            <Icon name={expanded ? 'up' : 'down'} />
          </Button>
        )}
      </div>
      <p ref={body} id={id} className="run-instructions-text" data-expanded={expanded}>{text}</p>
    </section>
  );
}
