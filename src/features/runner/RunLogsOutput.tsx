import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RunLogLine, RunLogStream } from '../../../shared/run-protocol';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/controls';
import { Button } from '../../ui/shadcn/button';
import { EmptyDescription } from '../../ui/shadcn/empty';
import type { LogDeliveryIssue } from './useRunLogBuckets';

const FOLLOW_BOTTOM_THRESHOLD_PX = 8;
const LINES_PER_BLOCK = 64;

function splitIntoBlocks(lines: readonly RunLogLine[]) {
  const blocks: { id: number; lines: RunLogLine[] }[] = [];
  for (const line of lines) {
    // Use sequence numbers so evicting old output does not split every retained block again.
    const id = Math.floor((line.seq - 1) / LINES_PER_BLOCK);
    const last = blocks.at(-1);
    if (last?.id === id) last.lines.push(line);
    else blocks.push({ id, lines: [line] });
  }
  return blocks;
}

const RunLogBlock = memo(function RunLogBlock({ lines }: { lines: readonly RunLogLine[] }) {
  const runs: { seq: number; stream: RunLogStream; text: string[] }[] = [];
  for (const line of lines) {
    const last = runs.at(-1);
    const text = line.text || '\u00a0';
    if (last?.stream === line.stream) last.text.push(text);
    else runs.push({ seq: line.seq, stream: line.stream, text: [text] });
  }
  return runs.map(({ seq, stream, text }) => (
    <div key={seq} className={`run-logs-block stream-${stream}`}>{text.join('\n')}</div>
  ));
}, (previous, next) => previous.lines.length === next.lines.length
  && previous.lines.every((line, index) => line === next.lines[index]));

export const RunLogsOutput = memo(function RunLogsOutput({ lines, query, issue }: {
  lines: readonly RunLogLine[];
  query: string;
  issue?: LogDeliveryIssue;
}) {
  const { t: { run: t } } = useI18n();
  const [following, setFollowing] = useState(true);
  const viewportRef = useRef<HTMLDivElement>(null);
  const previousTop = useRef(0);
  const filter = query.trim().toLowerCase();
  const live = !issue || issue === 'historyFailed';
  const historyMissing = issue === 'historyFailed' || issue === 'unavailable';
  const visible = useMemo(() => filter ? lines.filter((line) => line.text.toLowerCase().includes(filter)) : lines, [lines, filter]);
  const blocks = useMemo(() => splitIntoBlocks(visible), [visible]);

  function followTail(viewport: HTMLDivElement) {
    viewport.scrollTop = viewport.scrollHeight;
    previousTop.current = viewport.scrollTop;
  }

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    if (following) followTail(viewport);
    else if (viewport.scrollHeight <= viewport.clientHeight) setFollowing(true);
  }, [following, visible]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !following) return;
    const observer = new ResizeObserver(() => followTail(viewport));
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [following]);

  return (
    <>
      <div
        ref={viewportRef}
        className="run-logs-viewport"
        role="log"
        aria-label={t.logsWindowTitle}
        aria-live="off"
        tabIndex={0}
        onScroll={({ currentTarget: viewport }) => {
          const movingUp = viewport.scrollTop < previousTop.current;
          previousTop.current = viewport.scrollTop;
          const distanceFromBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
          setFollowing(!movingUp && distanceFromBottom <= FOLLOW_BOTTOM_THRESHOLD_PX);
        }}
      >
        {blocks.length === 0 ? (
          (!historyMissing || lines.length > 0) && (
            <EmptyDescription className="run-logs-no-output">{filter ? t.logsNoMatches : t.logsNoOutputYet}</EmptyDescription>
          )
        ) : blocks.map((block) => <RunLogBlock key={block.id} lines={block.lines} />)}
      </div>
      <footer className="run-logs-footer">
        <span>{filter ? t.logsMatchCount(visible.length, lines.length) : t.logsLineCount(lines.length)}</span>
        {visible.length > 0 && (following ? (
          live && <span className="run-logs-follow-state"><Icon name="check" />{t.logsFollowingLatest}</span>
        ) : (
          <Button
            className="run-logs-follow-button"
            onClick={() => {
              viewportRef.current?.focus({ preventScroll: true });
              setFollowing(true);
            }}
          >
            <Icon name="down" />{t.logsFollowBottom}
          </Button>
        ))}
      </footer>
    </>
  );
});
