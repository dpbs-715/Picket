import type { RefObject } from 'react';
import type {
  CPushQaItem,
  CustomActionLink,
  WorkflowTimelineItem,
} from '../../../../shared/custom-action-protocol';
import { useI18n } from '../../../i18n';
import { Icon } from '../../../ui/controls';
import { Badge } from '../../../ui/shadcn/badge';
import { Button } from '../../../ui/shadcn/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../../ui/shadcn/collapsible';
import type { ActiveActionRun, Message } from '../state/workbench';
import { RunInstructions } from './RunInstructions';
import { MessageBlocks } from './MessageBlocks';
import { MessageLink } from './MessageLink';

interface MessageDockBodyProps {
  primary: Message;
  secondary: Message[];
  run?: Pick<ActiveActionRun, 'runId' | 'extraPrompt'>;
  onReusePrompt?(runId: string): void;
  scrollRef: RefObject<HTMLDivElement | null>;
  editorShort: string;
  hasCardBlocks: boolean;
  isQuestionnaire: boolean;
  currentQuestionText?: string;
  effectiveLinks?: CustomActionLink[];
  timeline: WorkflowTimelineItem[];
  qaLog: CPushQaItem[];
  hasTraceDetails: boolean;
  collapseTraceByDefault: boolean;
  detailsOpen: boolean;
  onToggleDetails(): void;
  onScrollStickChange(atBottom: boolean): void;
  onOpenFile(fileId: string): void;
  onOpenRepoPath(path: string, line?: number): void;
}

function TraceDetails({
  timeline,
  qaLog,
}: {
  timeline: WorkflowTimelineItem[];
  qaLog: CPushQaItem[];
}) {
  const { t } = useI18n();
  return (
    <>
      {timeline.length > 0 && (
        <div className="session-timeline" aria-label={t.dock.timelineLabel}>
          {timeline.map((step, index) => (
            <div className={`timeline-step timeline-${step.state}`} key={`${index}:${step.label}`}>
              <span className="status-dot" aria-hidden="true" />
              <span className="d2-sr-only">{t.dock.timelineStates[step.state]} </span>
              <span className={step.state === 'failed' ? 'timeline-failure-detail' : 'truncate'}>{step.label}</span>
            </div>
          ))}
        </div>
      )}
      {qaLog.length > 0 && (
        <div className="session-qa-log" aria-label={t.dock.qaLogLabel}>
          {qaLog.map((qa) => (
            <div className="qa-entry small muted" key={qa.questionId}>
              <span className="truncate">{t.dock.qaEntry(qa.question, qa.answer)}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

export function MessageDockBody({
  primary,
  secondary,
  run,
  onReusePrompt,
  scrollRef,
  editorShort,
  hasCardBlocks,
  isQuestionnaire,
  currentQuestionText,
  effectiveLinks,
  timeline,
  qaLog,
  hasTraceDetails,
  collapseTraceByDefault,
  detailsOpen,
  onToggleDetails,
  onScrollStickChange,
  onOpenFile,
  onOpenRepoPath,
}: MessageDockBodyProps) {
  const { t } = useI18n();

  return (
    <div
      ref={scrollRef}
      className="d2-scroll scroll-area"
      onScroll={(event) => {
        const el = event.currentTarget;
        onScrollStickChange(el.scrollHeight - el.scrollTop - el.clientHeight <= 24);
      }}
    >
      {run?.extraPrompt && (
        <RunInstructions key={run.runId} text={run.extraPrompt}
          onReuse={onReusePrompt && (() => onReusePrompt(run.runId))} />
      )}
      {hasCardBlocks && primary.card?.blocks && (
        <MessageBlocks
          blocks={primary.card.blocks}
          editorShort={editorShort}
          onOpenRepoPath={onOpenRepoPath}
        />
      )}

      {!hasCardBlocks
        && !isQuestionnaire
        && primary.description
        && primary.description.trim() !== (primary.progress?.label ?? '').trim() && (
        <p className="d2-fallback-desc">{primary.description}</p>
      )}

      {!hasCardBlocks && isQuestionnaire && primary.description && primary.description !== currentQuestionText && (
        <p className="d2-fallback-desc">{primary.description}</p>
      )}

      {!!primary.files?.length && (
        <div className="d2-pill-row">
          {primary.files.map((file) => (
            <Button
              key={file.id}
              className="d2-pill"
              onClick={() => onOpenFile(file.id)}
            >
              <Icon name="fileCode" />
              <span className="mono truncate">{file.label}</span>
              {file.badge && <Badge className="d2-pill-badge warning">{file.badge}</Badge>}
              <Icon name="arrowUpRight" />
            </Button>
          ))}
        </div>
      )}

      {!!primary.commits?.length && (
        <div className="d2-commits">
          {primary.commits.map((commit) => (
            <div className="d2-commit-row mono" key={commit.hash}>
              <Icon name="commit" className="accent" />
              <span className="accent d2-commit-hash">{commit.hash}</span>
              <span className="truncate" title={commit.title}>{commit.title}</span>
            </div>
          ))}
        </div>
      )}

      {!!effectiveLinks?.length && (
        <div className="d2-pill-row">
          {effectiveLinks.map((link) => <MessageLink key={`${link.label}:${link.url}`} {...link} />)}
        </div>
      )}

      {hasTraceDetails && (
        collapseTraceByDefault ? (
          <Collapsible className="d2-trace-disclosure" open={detailsOpen} onOpenChange={onToggleDetails}>
            <CollapsibleTrigger className="d2-skipped-toggle">
              <Icon name={detailsOpen ? 'down' : 'right'} />
              <span>{t.dock.detailsToggle}</span>
            </CollapsibleTrigger>
            <CollapsibleContent><TraceDetails timeline={timeline} qaLog={qaLog} /></CollapsibleContent>
          </Collapsible>
        ) : (
          <TraceDetails timeline={timeline} qaLog={qaLog} />
        )
      )}

      {secondary.map((message) => (
        <div className="secondary-message" key={message.id}>
          <Icon name="history" />
          <span className="truncate">{message.title}</span>
        </div>
      ))}
    </div>
  );
}
