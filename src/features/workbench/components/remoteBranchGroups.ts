import type { GitRemoteBranch } from '../../../../shared/git-read-protocol';

export type RemoteBranchTreeNodes = Map<string, RemoteBranchFolder | RemoteBranchLeaf>;

export interface RemoteBranchFolder {
  kind: 'folder';
  label: string;
  children: RemoteBranchTreeNodes;
}

interface RemoteBranchLeaf {
  kind: 'branch';
  label: string;
  branch: GitRemoteBranch;
}

const compareBranchLabels = new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).compare;

function getFolder(nodes: RemoteBranchTreeNodes, label: string): RemoteBranchFolder {
  const key = `folder:${label}`;
  const existing = nodes.get(key);
  if (existing?.kind === 'folder') return existing;
  const folder: RemoteBranchFolder = { kind: 'folder', label, children: new Map() };
  nodes.set(key, folder);
  return folder;
}

function sortSiblings(nodes: RemoteBranchTreeNodes): void {
  const ordered = Array.from(nodes).sort(([leftKey, left], [rightKey, right]) => {
    if (left.kind !== right.kind) return left.kind === 'folder' ? -1 : 1;
    return compareBranchLabels(left.label, right.label)
      || (leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0);
  });
  nodes.clear();
  for (const [key, node] of ordered) {
    if (node.kind === 'folder') sortSiblings(node.children);
    nodes.set(key, node);
  }
}

export function buildRemoteBranchTree(branches: readonly GitRemoteBranch[]): RemoteBranchTreeNodes {
  const roots: RemoteBranchTreeNodes = new Map();
  for (const branch of branches) {
    // Git already resolved the remote name, which can itself contain a slash.
    let folder = getFolder(roots, branch.remote);
    const segments = branch.localName.split('/');
    for (const prefix of segments.slice(0, -1)) {
      folder = getFolder(folder.children, prefix);
    }
    folder.children.set(`branch:${branch.name}`, { kind: 'branch', label: segments[segments.length - 1], branch });
  }
  sortSiblings(roots);
  return roots;
}

export function containsLocalBranch(nodes: RemoteBranchTreeNodes, localName: string): boolean {
  for (const node of nodes.values()) {
    if (node.kind === 'branch' ? node.branch.localName === localName : containsLocalBranch(node.children, localName)) return true;
  }
  return false;
}
