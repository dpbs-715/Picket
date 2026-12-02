import { expect, it } from 'vitest';
import { buildRemoteBranchTree, containsLocalBranch, type RemoteBranchTreeNodes } from './remoteBranchGroups';

type TreeLabels = [string, string | TreeLabels][];
function labels(nodes: RemoteBranchTreeNodes): TreeLabels {
  return Array.from(nodes.values(), (node) => [node.label, node.kind === 'folder' ? labels(node.children) : node.branch.name]);
}

it('groups direct and deeply nested remote branches without changing their checkout names', () => {
  const tree = buildRemoteBranchTree([
    { name: 'origin/dev', remote: 'origin', localName: 'dev' },
    { name: 'origin/fix/build/cache', remote: 'origin', localName: 'fix/build/cache' },
    { name: 'origin/fix/build/deps', remote: 'origin', localName: 'fix/build/deps' },
    { name: 'origin/main', remote: 'origin', localName: 'main' },
    { name: 'team/mirror/fix/build/cache', remote: 'team/mirror', localName: 'fix/build/cache' },
  ]);

  expect(labels(tree)).toEqual([
    ['origin', [
      ['fix', [['build', [['cache', 'origin/fix/build/cache'], ['deps', 'origin/fix/build/deps']]]]],
      ['dev', 'origin/dev'],
      ['main', 'origin/main'],
    ]],
    ['team/mirror', [['fix', [['build', [['cache', 'team/mirror/fix/build/cache']]]]]]],
  ]);
  expect(containsLocalBranch(tree, 'fix/build/cache')).toBe(true);
  expect(containsLocalBranch(tree, 'fix/build')).toBe(false);
  expect(containsLocalBranch(tree, 'cache')).toBe(false);
});

it('sorts remote roots and each level by name, with folders first and numeric suffixes in order', () => {
  const branches = [
    ['upstream', 'main'],
    ['origin', 'main'],
    ['origin', 'release/v10'],
    ['origin', 'fix/timeout'],
    ['origin', 'release/v2'],
    ['origin', 'dev'],
  ].map(([remote, localName]) => ({ name: `${remote}/${localName}`, remote, localName }));
  const expected = [
    ['origin', [
      ['fix', [['timeout', 'origin/fix/timeout']]],
      ['release', [['v2', 'origin/release/v2'], ['v10', 'origin/release/v10']]],
      ['dev', 'origin/dev'],
      ['main', 'origin/main'],
    ]],
    ['upstream', [['main', 'upstream/main']]],
  ];
  expect(labels(buildRemoteBranchTree(branches))).toEqual(expected);
  expect(labels(buildRemoteBranchTree(branches.toReversed()))).toEqual(expected);
});
