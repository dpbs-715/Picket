import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  MessageBlock,
  MessageChecklistItem,
  MessageFactItem,
  MessageFindingItem,
} from '../../../../shared/message-user-protocol';
import { useI18n } from '../../../i18n';
import { Icon } from '../../../ui/controls';
import { Alert } from '../../../ui/shadcn/alert';
import { Badge } from '../../../ui/shadcn/badge';
import { Button } from '../../../ui/shadcn/button';
import { Spinner } from '../../../ui/shadcn/spinner';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../../ui/shadcn/collapsible';
import { EmptyDescription } from '../../../ui/shadcn/empty';
import { ButtonTooltip } from '../../../ui/shadcn/tooltip';
import { splitPath } from '../state/workbench';
import { MessageLink } from './MessageLink';

interface Props {
  blocks: MessageBlock[];
  editorShort: string;
  onOpenRepoPath?: (path: string, line?: number) => void;
}

const SAFE_URL_RE = /^https?:\/\/[^\s<>()]+$/i;
const INLINE_TOKEN_RE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>()]+)/g;

function renderInlineMarkdown(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let matchIndex = 0;

  for (const match of text.matchAll(INLINE_TOKEN_RE)) {
    const token = match[0];
    const start = match.index ?? 0;
    if (start > lastIndex) {
      nodes.push(text.slice(lastIndex, start));
    }
    const key = `${keyPrefix}:${matchIndex++}`;
    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      nodes.push(
        <code key={key} className="d2-md-code mono">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**') && token.length >= 4) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(token);
      if (linkMatch && SAFE_URL_RE.test(linkMatch[2])) {
        nodes.push(<MessageLink key={key} inline label={linkMatch[1]} url={linkMatch[2]} />);
      } else {
        nodes.push(token);
      }
    } else if (SAFE_URL_RE.test(token)) {
      const trimmed = token.replace(/[.,;:!?)]+$/, '');
      const trailing = token.slice(trimmed.length);
      nodes.push(
        <Fragment key={key}>
          <MessageLink inline label={trimmed} url={trimmed} />
          {trailing}
        </Fragment>,
      );
    } else {
      nodes.push(token);
    }
    lastIndex = start + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function SafeMarkdown({ content }: { content: string }) {
  const normalized = content.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const elements: ReactNode[] = [];
  let i = 0;
  let keyCounter = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      elements.push(
        <pre key={`code-${keyCounter++}`} className="d2-pre d2-md-pre mono scroll-area">
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      elements.push(
        <div key={`h-${keyCounter++}`} className="d2-md-h">
          {renderInlineMarkdown(headingMatch[2], `h-${keyCounter}`)}
        </div>,
      );
      i += 1;
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''));
        i += 1;
      }
      elements.push(
        <ul key={`ul-${keyCounter++}`} className="d2-md-list">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item, `ul-${keyCounter}-${idx}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      elements.push(
        <ol key={`ol-${keyCounter++}`} className="d2-md-list is-ordered">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item, `ol-${keyCounter}-${idx}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    const paraLines: string[] = [trimmed];
    i += 1;
    while (
      i < lines.length
      && lines[i].trim() !== ''
      && !lines[i].trim().startsWith('```')
      && !/^(#{1,3})\s+/.test(lines[i].trim())
      && !/^[-*]\s+/.test(lines[i].trim())
      && !/^\d+\.\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    elements.push(
      <p key={`p-${keyCounter++}`} className="d2-md-p">
        {renderInlineMarkdown(paraLines.join(' '), `p-${keyCounter}`)}
      </p>,
    );
  }

  return <div className="d2-md">{elements}</div>;
}

function factToneClass(tone?: MessageFactItem['tone']): string {
  switch (tone) {
    case 'success':
      return 'is-success';
    case 'warning':
      return 'is-warning';
    case 'danger':
      return 'is-danger';
    default:
      return '';
  }
}

function findingSeverityClass(severity: MessageFindingItem['severity']): string {
  switch (severity) {
    case 'high':
      return 'sev-high';
    case 'medium':
      return 'sev-medium';
    case 'low':
      return 'sev-low';
    default:
      return 'sev-info';
  }
}

function ChecklistStatusIcon({ status }: { status: MessageChecklistItem['status'] }) {
  switch (status) {
    case 'pass':
      return <span className="d2-check-icon is-pass"><Icon name="checkCircle" /></span>;
    case 'fail':
      return <span className="d2-check-icon is-fail"><Icon name="xCircle" /></span>;
    case 'warn':
      return <span className="d2-check-icon is-warn"><Icon name="alertCircle" /></span>;
    case 'running':
      return <span className="d2-check-icon is-running"><Spinner /></span>;
    default:
      return <span className="d2-check-icon is-skip" aria-hidden="true"><span className="d2-skip-dot" /></span>;
  }
}

export function MessageCopyButton({ content, failureLabel }: { content: string; failureLabel?: string }) {
  const { t: { dock } } = useI18n();
  const [status, setStatus] = useState<'copying' | 'copied' | 'failed'>();
  const copying = useRef(false);
  const feedback = status === 'copied' ? dock.copiedCode : status === 'failed' ? failureLabel ?? dock.copyCodeFailed : '';

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setStatus(undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  async function copy() {
    if (copying.current) return;
    copying.current = true;
    setStatus('copying');
    try {
      await navigator.clipboard.writeText(content);
      setStatus('copied');
    } catch {
      setStatus('failed');
    } finally {
      copying.current = false;
    }
  }

  return (
    <>
      <Button className={`d2-ibtn ${status === 'copied' ? 'is-copied' : ''}`}
        disabled={status === 'copying'} aria-busy={status === 'copying' || undefined}
        tooltip={feedback || dock.copyCode} aria-label={dock.copyCode} onClick={copy}>
        {status === 'copying' ? <Spinner /> : <Icon name={status === 'copied' ? 'check' : status === 'failed' ? 'xCircle' : 'copy'} />}
      </Button>
      <span className="d2-sr-only" role="status" aria-live="polite">{feedback}</span>
    </>
  );
}

export function MessageBlocks({ blocks, editorShort, onOpenRepoPath }: Props) {
  const { t } = useI18n();
  const [codeOpenMap, setCodeOpenMap] = useState<Record<number, boolean>>({});
  const [skippedOpenMap, setSkippedOpenMap] = useState<Record<number, boolean>>({});

  return (
    <div className="d2-blocks">
      {blocks.map((block, idx) => {
        if (block.type === 'markdown') {
          return (
            <div key={idx} className="d2-block-markdown">
              <SafeMarkdown content={block.content} />
            </div>
          );
        }

        if (block.type === 'callout') {
          const tone = block.tone ?? 'info';
          const iconName = tone === 'success'
            ? 'checkCircle'
            : tone === 'danger'
              ? 'xCircle'
              : tone === 'warning'
                ? 'alertCircle'
                : 'info';
          const role = tone === 'danger' ? 'alert' : tone === 'success' ? 'status' : 'note';
          return (
            <Alert key={idx} className={`d2-callout is-${tone}`} role={role}>
              <span className="d2-callout-icon" aria-hidden="true">
                <Icon name={iconName} />
              </span>
              <div className="d2-callout-body min-width-zero">
                {block.title && <div className="d2-callout-title">{block.title}</div>}
                <div className="d2-callout-content">{block.content}</div>
              </div>
            </Alert>
          );
        }

        if (block.type === 'facts') {
          return (
            <div key={idx} className="d2-block-section">
              {block.heading && <div className="d2-block-heading">{block.heading}</div>}
              <div className={`d2-facts-bar ${block.items.length === 1 ? 'is-single' : ''}`}>
                {block.items.map((item, itemIdx) => (
                  <div key={`${item.label}:${itemIdx}`} className="d2-fact-seg">
                    <div className="d2-fact-label truncate">{item.label}</div>
                    <div
                      className={`d2-fact-value truncate ${item.mono ? 'mono' : ''} ${factToneClass(item.tone)}`}
                      title={item.value}
                    >
                      {item.value}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        }

        if (block.type === 'findings') {
          const skipOpen = Boolean(skippedOpenMap[idx]);
          return (
            <div key={idx} className="d2-block-section">
              {block.heading && <div className="d2-block-heading">{block.heading}</div>}
              <div className="d2-group">
                {block.items.length === 0 ? (
                  <div className="d2-group-row d2-findings-empty">
                    <span className="d2-check-icon is-pass"><Icon name="checkCircle" /></span>
                    <EmptyDescription render={<span />}>{block.emptyText || t.dock.emptyFindingsDefault}</EmptyDescription>
                  </div>
                ) : (
                  block.items.map((finding, fIdx) => {
                    const locName = finding.path ? splitPath(finding.path).name : '';
                    const locLabel = locName ? `${locName}${finding.line ? `:${finding.line}` : ''}` : '';
                    const clickable = Boolean(finding.path && onOpenRepoPath);
                    const tagText = finding.tag || t.dock.severityLabels[finding.severity];
                    const inner = (
                      <>
                        <div className="d2-finding-head">
                          <Badge className={`d2-sev-tag mono ${findingSeverityClass(finding.severity)}`}>
                            {tagText}
                          </Badge>
                          <span className="d2-finding-title">{finding.title}</span>
                        </div>
                        <div className="d2-finding-detail">{finding.detail}</div>
                        {locLabel && (
                          <div className="d2-row-foot">
                            <span className="mono truncate" title={finding.path}>{locLabel}</span>
                            {clickable && (
                              <span className="d2-jump-cue">
                                {t.dock.openInEditor(editorShort)}
                                <Icon name="arrowUpRight" />
                              </span>
                            )}
                          </div>
                        )}
                      </>
                    );
                    if (clickable) {
                      return (
                        <Button
                          key={fIdx}
                          className="d2-group-row is-clickable"
                          data-finding-path={finding.path}
                          data-finding-line={finding.line}
                          onClick={() => onOpenRepoPath!(finding.path!, finding.line)}
                        >
                          {inner}
                        </Button>
                      );
                    }
                    return (
                      <div key={fIdx} className="d2-group-row">
                        {inner}
                      </div>
                    );
                  })
                )}
                {block.skipped && block.skipped.length > 0 && (
                  <Collapsible className="d2-skipped-wrap" open={skipOpen}
                    onOpenChange={(open) => setSkippedOpenMap((prev) => ({ ...prev, [idx]: open }))}>
                    <CollapsibleTrigger className="d2-skipped-toggle">
                      <Icon name={skipOpen ? 'down' : 'right'} />
                      <span>{t.dock.skippedFilesToggle(block.skipped.length)}</span>
                    </CollapsibleTrigger>
                    <CollapsibleContent className="d2-skipped-list">
                      {block.skipped.map((entry, sIdx) => (
                        <div key={`${entry.path}:${sIdx}`} className="d2-skipped-item">
                          <span className="mono d2-skipped-path">{entry.path}</span>
                          <span> · {entry.reason}</span>
                        </div>
                      ))}
                    </CollapsibleContent>
                  </Collapsible>
                )}
              </div>
            </div>
          );
        }

        if (block.type === 'checklist') {
          return (
            <div key={idx} className="d2-block-section">
              {block.heading && <div className="d2-block-heading">{block.heading}</div>}
              <div className="d2-group">
                {block.items.map((item, cIdx) => (
                  <div key={`${item.label}:${cIdx}`} className="d2-group-row d2-checklist-row">
                    <ChecklistStatusIcon status={item.status} />
                    <span className="d2-sr-only">{t.dock.checklistStates[item.status]} </span>
                    <div className="min-width-zero d2-checklist-body">
                      <div className={`d2-checklist-label ${item.status === 'fail' ? 'is-fail' : ''}`}>
                        {item.label}
                      </div>
                      {item.detail && <div className="d2-checklist-detail">{item.detail}</div>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        }

        if (block.type === 'code') {
          const lineCount = block.content.split('\n').length;
          const defaultOpen = block.collapsed !== undefined ? !block.collapsed : lineCount <= 8;
          const open = codeOpenMap[idx] !== undefined ? codeOpenMap[idx] : defaultOpen;
          return (
            <Collapsible key={idx} className="d2-group d2-code-well" open={open}
              onOpenChange={(next) => setCodeOpenMap((prev) => ({ ...prev, [idx]: next }))}>
              <div className="d2-code-bar">
                <ButtonTooltip text={open ? t.dock.collapseCode : t.dock.expandCode}>
                  <CollapsibleTrigger className="d2-code-title-btn min-width-zero">
                    <Icon name="terminal" className="d2-code-term-icon" />
                    <span className="truncate">{block.title || t.dock.defaultCodeTitle}</span>
                    <span className="mono d2-code-lines">{t.dock.codeLines(lineCount)}</span>
                    <Icon name={open ? 'up' : 'down'} />
                  </CollapsibleTrigger>
                </ButtonTooltip>
                <MessageCopyButton key={block.content} content={block.content} />
              </div>
              <CollapsibleContent render={<pre />} className="d2-pre mono scroll-area">
                <code>{block.content}</code>
              </CollapsibleContent>
            </Collapsible>
          );
        }

        return (
          <div key={idx} className="d2-block-section">
            {block.heading && <div className="d2-block-heading">{block.heading}</div>}
            <div className="d2-pill-row">
              {block.items.map((item, fIdx) => {
                const { name } = splitPath(item.path);
                const label = `${name}${item.line ? `:${item.line}` : ''}`;
                return (
                  <Button
                    key={`${item.path}:${item.line ?? ''}:${fIdx}`}
                    className="d2-pill"
                    title={item.path}
                    disabled={!onOpenRepoPath}
                    onClick={() => onOpenRepoPath?.(item.path, item.line)}
                  >
                    <Icon name="fileCode" />
                    <span className="mono truncate">{label}</span>
                    {item.badge && <Badge className="d2-pill-badge">{item.badge}</Badge>}
                  </Button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
