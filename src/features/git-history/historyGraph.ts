import type { GitHistoryCommit } from '../../../shared/git-history-protocol';

interface Lane { oid: string; color: number }
interface Edge { from: number; to: number; color: number; part: 'through' | 'incoming' | 'parent' }
export interface HistoryGraphRow { column: number; color: number; edges: Edge[] }

export function buildHistoryGraph(commits: readonly Pick<GitHistoryCommit, 'oid' | 'parents'>[]) {
  let lanes: Lane[] = [];
  let nextColor = 0;
  let laneCount = 1;
  const rows = commits.map(({ oid, parents }) => {
    const before = lanes;
    const incoming = before.findIndex((lane) => lane.oid === oid);
    const column = incoming < 0 ? before.length : incoming;
    const color = incoming < 0 ? nextColor++ : before[incoming].color;
    const after = before.filter((lane) => lane.oid !== oid);
    const parentSet = [...new Set(parents)];
    const newLanes = parentSet.flatMap((parent, index) => after.some((lane) => lane.oid === parent)
      ? [] : [{ oid: parent, color: index === 0 ? color : nextColor++ }]);
    after.splice(column, 0, ...newLanes);
    const edges = before.flatMap<Edge>((lane, from) => lane.oid === oid
      ? [{ from, to: column, color, part: 'incoming' }]
      : [{ from, to: after.findIndex((next) => next.oid === lane.oid), color: lane.color, part: 'through' }]);
    for (const parent of parentSet) {
      const to = after.findIndex((lane) => lane.oid === parent);
      edges.push({ from: column, to, color: after[to].color, part: 'parent' });
    }
    lanes = after;
    laneCount = Math.max(laneCount, before.length, after.length, column + 1);
    return { column, color, edges };
  });
  return { rows, laneCount };
}
