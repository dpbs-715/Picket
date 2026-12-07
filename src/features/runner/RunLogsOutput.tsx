import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RunLogLine, RunLogStream } from '../../../shared/run-protocol';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/controls';
import { Button } from '../../ui/shadcn/button';
import { EmptyDescription } from '../../ui/shadcn/empty';

const FOLLOW_BOTTOM_THRESHOLD_PX = 32;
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

export const RunLogsOutput = memo(function RunLogsOutput({ lines }: { lines: readonly RunLogLine[] }) {
  const { t: { run: t } } = useI18n();
  const [following, setFollowing] = useState(true);
  const viewportRef = useRef<HTMLDivElement>(null);
  const blocks = useMemo(() => splitIntoBlocks(lines), [lines]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (viewport && following) viewport.scrollTop = viewport.scrollHeight;
  }, [following, lines]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !following) return;
    const observer = new ResizeObserver(() => { viewport.scrollTop = viewport.scrollHeight; });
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
          const distanceFromBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
          setFollowing(distanceFromBottom <= FOLLOW_BOTTOM_THRESHOLD_PX);
        }}
      >
        {blocks.length === 0 ? (
          <EmptyDescription className="run-logs-no-output">{t.logsNoOutputYet}</EmptyDescription>
        ) : blocks.map((block) => <RunLogBlock key={block.id} lines={block.lines} />)}
      </div>
      <footer className="run-logs-footer">
        <span>{t.logsLineCount(lines.length)}</span>
        {lines.length > 0 && (following ? (
          <span className="run-logs-follow-state"><Icon name="check" />{t.logsFollowingLatest}</span>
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
