import { describe, expect, it } from 'vitest';
import { buildHistoryGraph } from './historyGraph';

describe('commit graph', () => {
  it('splits a merge into its two actual parents and joins shared ancestry', () => {
    const graph = buildHistoryGraph([
      { oid: 'merge', parents: ['main', 'topic'] },
      { oid: 'topic', parents: ['base'] },
      { oid: 'main', parents: ['base'] },
      { oid: 'base', parents: [] },
    ]);
    expect(graph.laneCount).toBe(2);
    expect(graph.rows.map((row) => row.column)).toEqual([0, 1, 0, 0]);
    expect(graph.rows[0].edges.filter((edge) => edge.part === 'parent').map((edge) => edge.to)).toEqual([0, 1]);
    expect(graph.rows[2].edges).toContainEqual({ from: 1, to: 0, color: 1, part: 'through' });
    expect(graph.rows[3].edges.map((edge) => edge.part)).toEqual(['incoming']);
  });

  it('does not invent edges between independent histories and preserves earlier lanes when paging', () => {
    const first = [{ oid: 'branch-a', parents: ['root-a'] }, { oid: 'branch-b', parents: ['root-b'] }];
    const graph = buildHistoryGraph([...first, { oid: 'root-a', parents: [] }, { oid: 'root-b', parents: [] }]);
    expect(graph.rows.slice(0, 2)).toEqual(buildHistoryGraph(first).rows);
    expect(graph.rows[1].edges.some((edge) => edge.part === 'incoming')).toBe(false);
    expect(graph.rows[1].column).toBe(1);
    expect(graph.rows[3].edges.map((edge) => edge.part)).toEqual(['incoming']);
  });
});
