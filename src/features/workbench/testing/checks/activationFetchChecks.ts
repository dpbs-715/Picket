import { act } from 'react';
import type { LocalGitReply } from '../../../../../shared/local-git-protocol';
import { disconnectedBackend, type WorkbenchBackend } from '../backend';
import { fixture } from '../fixtures';
import { repositorySnapshot } from '../repository-fixture';
import { assert, type BrowserCheckHarness } from './harness';

export async function runActivationFetchChecks({ mount, checks, nextReadSequence }: BrowserCheckHarness) {
  for (const mode of ['typing', 'compact'] as const) {
    const state = fixture(mode);
    state.activeWorktreeId = 'pay-tree';
    const tree = state.worktrees.find((item) => item.worktreeId === 'pay-tree')!;
    tree.gitMetadataId = 'checkout';
    let reads = 0;
    const fetches: string[] = [];
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const backend: WorkbenchBackend = {
      ...disconnectedBackend, repositoryReadsAvailable: true,
      async execute(command) {
        if (command.kind !== 'refresh' && command.kind !== 'localGit') return disconnectedBackend.execute(command);
        const snapshot = repositorySnapshot(nextReadSequence());
        snapshot.repository.remotes = ['other', 'mirror'];
        const owner = snapshot.worktrees[0];
        owner.gitMetadataId = 'checkout';
        owner.branchToken = 'fresh-token';
        const reply = { protocolVersion: 1 as const, requestId: command.requestId, target: command.target, snapshot };
        if (command.kind === 'refresh') { reads++; return reply; }
        const op = command.operation;
        fetches.push(op.kind === 'fetchUpstream' ? `${op.upstream}:${command.branchToken}` : op.kind);
        await pending;
        if (mode === 'compact') throw new Error('Offline');
        snapshot.readSequence = nextReadSequence();
        owner.remote = { kind: 'tracked', branch: 'mirror/feat/pay', ahead: 2, behind: 7, localOnly: false };
        return { ...reply, kind: 'localGit', outcome: 'completed' } satisfies LocalGitReply;
      },
    };
    await mount(state, backend);
    const status = () => document.querySelector(mode === 'typing' ? '.remote-button' : '.compact-remote-button')?.textContent?.replace(/\s/g, '');
    const prompt = document.querySelector<HTMLTextAreaElement>('.prompt-textarea');
    prompt?.focus();
    prompt?.setSelectionRange(1, 3);
    const focus = () => act(async () => { window.dispatchEvent(new Event('focus')); });
    if (mode === 'compact') {
      const previous = Object.getOwnPropertyDescriptor(document, 'visibilityState');
      try {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        await focus();
        assert(!fetches.length, 'A hidden window must not fetch');
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      } finally {
        if (previous) Object.defineProperty(document, 'visibilityState', previous);
        else delete (document as { visibilityState?: unknown }).visibilityState;
      }
    } else await focus();
    assert(reads === 1 && status() === '↑2↓1', 'Local changes should be visible before the network finishes');
    assert(fetches.join() === 'mirror/feat/pay:fresh-token', 'Activation must fetch the fresh tracked upstream, not the first remote or the prior branch');
    await focus();
    await act(async () => { release(); });
    assert(status() === (mode === 'typing' ? '↑2↓7' : '↑2↓1'), 'Refresh should show the new counts or keep the local result on network failure');
    assert(!document.querySelector('.footer-notice-trigger, .compact-notice-trigger'), 'Automatic fetch must not replace feedback');
    if (prompt) assert(document.activeElement === prompt && prompt.selectionStart === 1 && prompt.selectionEnd === 3, 'Automatic fetch stole prompt focus or selection');
    await focus();
    assert(fetches.length === 1 && Number(reads) >= 3, 'Repeated activation should coalesce fetches, never suppress local refresh');
  }
  checks.push('Full and Compact activation: fresh upstream, immediate local refresh, deduplicated fetch, quiet offline fallback');
}
