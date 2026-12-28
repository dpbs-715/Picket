import { act, createElement } from 'react';
import type { GitBranchReply } from '../../../../../shared/git-branch-protocol';
import type { GitOpenFileReply } from '../../../../../shared/ide-protocol';
import type { WorkbenchRestoreReply, WorkbenchSaveRequest } from '../../../../../shared/workbench-persistence-protocol';
import { Workbench, disconnectedBackend, type WorkbenchBackend, type WorkbenchCommand } from '../backend';
import { targetOf } from '../../state/workbench';
import type { WorkbenchEvent } from '../../state/workbench';
import { fixture, releaseQuestion } from '../fixtures';
import { checkWorkbenchReconnect } from './workbenchReconnect';
import { repositoryReply, repositorySnapshot } from '../repository-fixture';
import { assert, button, checkboxState, click, clickElement, openSettingsTab, text, tick, type, type BrowserCheckHarness } from './harness';

export async function runRepositoryAndWorkflowChecks(harness: BrowserCheckHarness) {
  const { root, checks, zhLanguageLabel, nextKey, nextReadSequence, mount } = harness;
  // 12. Repository reads, pre-open prompt migration, focus refresh, read error recovery, and late refresh isolation:
  let refreshCount = 0, failRefresh = false;
  let hasSubmoduleChanges = true;
  let pointerVersion = 'checkout-v1';
  const reads: WorkbenchBackend = { ...disconnectedBackend, repositoryReadsAvailable: true, async execute(command) {
    if (command.kind !== 'openRepository' && command.kind !== 'refresh') return disconnectedBackend.execute(command);
    if (command.kind === 'refresh') { refreshCount++; if (failRefresh) throw new Error('Working directory temporarily unreadable'); }
    const reply = repositoryReply(command.requestId, nextReadSequence());
    if (hasSubmoduleChanges) {
      const tree = reply.snapshot!.worktrees[0];
      tree.submoduleChanges = ['vendor/dirty'];
      for (const [path, submodule] of [['.gitmodules', false], ['vendor/impeccable', true], ['vendor/other', true]] as const) {
        const checkoutOnly = path === 'vendor/impeccable';
        tree.files.push({
          id: path, path, submodule, status: checkoutOnly ? 'M' : 'A', gitStatus: checkoutOnly ? '.M' : 'A.',
          range: { kind: checkoutOnly ? 'unstaged' : 'staged', added: 1, removed: 0 }, binary: false, ignoredForReview: false,
          commitToken: `test-${path}`, contentVersion: checkoutOnly ? pointerVersion : 'staged-test',
        });
      }
    }
    if (command.kind === 'refresh') { reply.target = command.target; reply.snapshot!.activeWorktreeId = command.target.worktreeId; }
    return reply;
  } };
  const emptyWithModel = fixture('empty');
  emptyWithModel.connections = [{ id: 'conn-anthropic', name: 'Anthropic', provider: 'anthropic', keyHint: 'sk-a…test' }];
  emptyWithModel.models = [{ id: 'test-claude', connectionId: 'conn-anthropic', name: 'Claude Sonnet 4', provider: 'anthropic', modelId: 'claude-sonnet-4-20250514' }];
  emptyWithModel.activeModelId = 'test-claude';
  await mount(emptyWithModel, reads);
  await click('+ Prompt');
  let promptArea = document.querySelector<HTMLTextAreaElement>('.prompt-textarea')!;
  type(promptArea, 'Instruction written prior to opening repo'); await tick();
  await click('Open Local Repository…');
  promptArea = document.querySelector<HTMLTextAreaElement>('.prompt-textarea')!;
  assert(text().includes('real-contract-fixture') && promptArea.value === 'Instruction written prior to opening repo', 'Opening repository did not display snapshot or lost pre-open prompt');
  assert(
    checkboxState(document.querySelector('[aria-label="Select pnpm-lock.yaml"]')) === 'true'
      && text().includes('6/8 selected'),
    'All normal changes including lockfiles must start selected by default on real snapshot',
  );
  await clickElement(document.querySelector<HTMLButtonElement>('.submodule-changes-toggle')!);
  const submodules = document.querySelector('.submodule-changes')!;
  assert(submodules.textContent?.includes('vendor/dirty') && !submodules.querySelector('[role="checkbox"]'), 'Changes inside a submodule must remain read-only in the parent');
  const metadata = document.querySelector<HTMLElement>('[aria-label="Select .gitmodules"]')!;
  const impeccable = document.querySelector<HTMLElement>('[aria-label="Select vendor/impeccable"]')!;
  const otherSubmodule = document.querySelector<HTMLElement>('[aria-label="Select vendor/other"]')!;
  assert(checkboxState(metadata) === 'true' && checkboxState(impeccable) === 'false' && checkboxState(otherSubmodule) === 'false', 'Both staged and checkout-only pointers should begin unchecked');
  await act(async () => { metadata.click(); impeccable.click(); });
  assert(checkboxState(impeccable) === 'true' && checkboxState(otherSubmodule) === 'false' && checkboxState(metadata) === 'false' && !button('C-Push').disabled, 'Selecting one submodule affected another change');
  pointerVersion = 'checkout-v2';
  await click('Refresh Changes');
  assert(checkboxState(impeccable) === 'false', 'Refreshing a different submodule version must clear its previous selection');
  await act(async () => { document.querySelector<HTMLInputElement>('[aria-label="Select src/api/pay.ts"]')!.click(); });
  promptArea.focus(); promptArea.setSelectionRange(1, 5);
  hasSubmoduleChanges = false;
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  assert(refreshCount === 2 && document.activeElement === promptArea && promptArea.selectionStart === 1 && promptArea.selectionEnd === 5, 'Window focus refresh did not run or stole focus/selection');
  assert(promptArea.value === 'Instruction written prior to opening repo' && checkboxState(document.querySelector('[aria-label="Select src/api/pay.ts"]')) === 'false', 'Refresh overwrote prompt or manually unchecked selection');
  assert(!document.querySelector('.submodule-changes'), 'Refresh kept resolved submodule changes visible');
  checks.push('Staged and checkout-only submodule pointers have independent checkboxes; submodule file changes stay read-only');
  checks.push('Open repository receipt, initial prompt migration, default normal-file auto-selection, and window focus refresh');

  failRefresh = true; await click('Refresh Changes');
  assert(text().includes('Unable to read Git status') && !document.querySelector('.changes-heading, .footer-notice-trigger')
    && !text().includes('Working directory temporarily unreadable') && button('C-Push').disabled
    && promptArea.value === 'Instruction written prior to opening repo',
  'Read failure must explain the next step once, retain the prompt, and disable C-Push');
  await click('Technical Details');
  assert(document.querySelector('.worktree-read-detail-text')?.textContent === 'Working directory temporarily unreadable',
    'Git diagnostic detail must be available on demand');
  await click('Technical Details');
  failRefresh = false; await click('Retry Read');
  assert(!text().includes('Unable to read Git status') && document.querySelector<HTMLInputElement>('[aria-label="Select src/service/Order.ts"]'), 'Retry Read did not restore file list');
  checks.push('One Git read error, diagnostics on demand, preserved prompt, and Retry Read recovery');

  const delayed: { finish?: (reply: ReturnType<typeof repositoryReply>) => void; requestId?: string; target?: ReturnType<typeof targetOf> } = {};
  await mount(emptyWithModel, { ...reads, execute(command) {
    if (command.kind === 'refresh') return new Promise((resolve) => { delayed.finish = resolve; delayed.requestId = command.requestId; delayed.target = command.target; });
    return reads.execute(command);
  } });
  await click('Open Local Repository…');
  await click('Refresh Changes');
  await act(async () => { document.querySelector<HTMLButtonElement>('.branch-anchor > button')!.click(); });
  await act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>('.branch-menu .branch-group-toggle')].find((btn) => btn.textContent?.includes('Worktrees'))!.click();
  });
  await act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>('[data-branch-group="worktree"] button')].find((btn) => btn.textContent?.includes('fix/npe'))!.click();
  });
  assert(document.querySelector('.branch-anchor')!.textContent?.includes('fix/npe'), 'Worktree switch did not apply');
  assert(delayed.requestId && delayed.target && delayed.finish, 'Controlled refresh did not start');
  const lateReply = repositoryReply(delayed.requestId, nextReadSequence()); lateReply.target = delayed.target;
  await act(async () => { delayed.finish!(lateReply); });
  assert(document.querySelector('.branch-anchor')!.textContent?.includes('fix/npe'), 'Late refresh stole active worktree view');
  checks.push('Late refresh during worktree switch updates only target worktree without stealing view');

  await mount(fixture('empty'), { ...reads, async execute(command) {
    if (command.kind === 'openRepository') return { protocolVersion: 1, requestId: command.requestId, snapshot: null };
    return reads.execute(command);
  } });
  await click('+ Prompt');
  type(document.querySelector<HTMLTextAreaElement>('.prompt-textarea')!, 'Kept after cancel'); await tick();
  await click('Open Local Repository…');
  assert(document.querySelector<HTMLTextAreaElement>('.prompt-textarea')?.value === 'Kept after cancel' && text().includes('Open Your Git Repository'), 'Cancelling directory picker lost prompt or faked open');
  let rejectInvalidMetadata = false;
  const invalidMetadata = 'Git could not read this working directory. Check its .git metadata and access permissions.';
  await mount(fixture('empty'), { ...reads, async execute(command) {
    if (command.kind === 'openRepository' && rejectInvalidMetadata) throw new Error(invalidMetadata);
    return reads.execute(command);
  } });
  await click('Open Local Repository…');
  rejectInvalidMetadata = true;
  await click('real-contract-fixture');
  await click('Open Local Repository…');
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  assert(
    (document.querySelector('.footer-notice-announcement')?.textContent ?? '').includes(invalidMetadata)
      && text().includes('real-contract-fixture'),
    'Window focus auto-refresh must not wipe repository open errors',
  );
  checks.push('Directory picker cancellation and preservation of Git metadata errors across focus refresh');

  // 13. Branch switch, remote tracking branch checkout, and occupied worktree jump:
  let branchCallCount = 0;
  const branchResponse: { finish?: (reply: GitBranchReply) => void; command?: Extract<WorkbenchCommand, { kind: 'switchBranch' | 'checkoutRemoteBranch' }> } = {};
  const branches: WorkbenchBackend = { ...reads, execute(command) {
    if (command.kind !== 'switchBranch' && command.kind !== 'checkoutRemoteBranch') return reads.execute(command);
    branchCallCount++; branchResponse.command = command;
    return new Promise<GitBranchReply>((resolve) => { branchResponse.finish = resolve; });
  } };
  const localRow = async (name: string) => {
    const selector = `.branch-menu[data-open] [data-branch-group="local"] button[title="${name}"]`;
    await harness.waitUntil(() => !!document.querySelector(selector), `Local branch ${name} is visible`);
    await clickElement(document.querySelector<HTMLButtonElement>(selector)!);
  };
  const localAction = async (action: string) => {
    const selector = `.branch-inline-actions [data-branch-action="${action}"], .branch-action-menu[data-open] [data-branch-action="${action}"]`;
    await harness.waitUntil(() => !!document.querySelector(selector), `Open local branch actions: ${action}`);
    return document.querySelector<HTMLButtonElement>(selector)!;
  };
  await mount(fixture('empty'), branches); await click('Open Local Repository…');
  await click('+ Prompt');
  promptArea = document.querySelector<HTMLTextAreaElement>('.prompt-textarea')!;
  type(promptArea, 'Instruction during branch operation'); await tick();
  await act(async () => { document.querySelector<HTMLInputElement>('[aria-label="Select src/api/pay.ts"]')!.click(); document.querySelector<HTMLButtonElement>('.branch-anchor > button')!.click(); });
  await localRow('feat/invoice');
  assert((branchCallCount as number) === 0, 'Clicking a local branch must only open its action menu');
  const checkout = await localAction('checkout');
  await act(async () => { checkout.click(); checkout.click(); });
  assert(branchCallCount === 1 && branchResponse.command?.kind === 'switchBranch' && branchResponse.command.branch === 'feat/invoice' && branchResponse.command.branchToken, 'switchBranch duplicated or omitted branchToken');
  assert(document.querySelector('.branch-anchor > button')?.textContent?.includes('feat/pay'), 'UI faked branch switch before Git reply');
  type(promptArea, 'Newer instruction typed while waiting for Git'); await tick();
  const branchSnapshot = repositoryReply(branchResponse.command!.requestId, nextReadSequence()).snapshot!;
  branchSnapshot.worktrees[0].branch = 'feat/invoice'; branchSnapshot.worktrees[0].branchToken = 'updated-branch-token';
  await act(async () => { branchResponse.finish!({ protocolVersion: 1, kind: 'branch', requestId: branchResponse.command!.requestId, target: branchResponse.command!.target, action: 'switchBranch', outcome: 'completed', snapshot: branchSnapshot }); });
  await harness.waitUntil(() => !document.querySelector('.branch-menu') && !!document.querySelector('.branch-anchor > button')?.textContent?.includes('feat/invoice'), 'Branch switch should apply the Git snapshot and close the menu');
  assert(promptArea.value === 'Newer instruction typed while waiting for Git' && checkboxState(document.querySelector('[aria-label="Select src/api/pay.ts"]')) === 'false', 'Branch switch reply overwrote newer prompt or selection');
  const branchReceipt = () => document.querySelector('.footer-notice-announcement')?.textContent;
  assert(branchReceipt() === 'Switched to feat/invoice.', 'Local branch receipt should only announce the destination');
  await act(async () => { document.querySelector<HTMLButtonElement>('.branch-anchor > button')!.click(); });
  assert(document.querySelector('.branch-menu [data-branch-group="local"] .branch-menu-name')?.textContent === 'feat/invoice',
    'Full branch menu must rank the confirmed destination ahead of unused branches');
  await act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>('.branch-menu .branch-group-toggle')].find((btn) => btn.textContent?.includes('Remote Branches'))!.click();
  });
  await clickElement(document.querySelector<HTMLButtonElement>('[data-branch-group="remote"] .remote-branch-folder[title="feat"]')!);
  assert(branchCallCount === 1, 'Expanding a remote branch prefix must not submit a Git command');
  await click('mirror/feat/reconcile');
  assert((branchCallCount as number) === 1 && document.querySelector('.branch-anchor > button')?.textContent?.includes('feat/invoice'),
    'Clicking a remote branch must open its actions without switching or creating a local branch');
  await clickElement(await localAction('checkout'));
  const remoteCmd = branchResponse.command as Extract<WorkbenchCommand, { kind: 'switchBranch' | 'checkoutRemoteBranch' }> | undefined;
  assert((branchCallCount as number) === 2 && remoteCmd?.kind === 'checkoutRemoteBranch' && remoteCmd.branch === 'mirror/feat/reconcile', 'Clicking remote branch did not dispatch checkoutRemoteBranch');
  const remoteCheckoutSnapshot = repositoryReply(remoteCmd.requestId, nextReadSequence()).snapshot!;
  remoteCheckoutSnapshot.worktrees[0].branch = 'feat/reconcile';
  remoteCheckoutSnapshot.worktrees[0].branchToken = 'remote-checkout-token';
  remoteCheckoutSnapshot.repository.branches.push({ name: 'feat/reconcile', worktreeId: 'pay-tree' });
  await act(async () => { branchResponse.finish!({ protocolVersion: 1, kind: 'branch', requestId: remoteCmd.requestId, target: remoteCmd.target, action: 'checkoutRemoteBranch', outcome: 'completed', snapshot: remoteCheckoutSnapshot }); });
  await harness.waitUntil(() => !document.querySelector('.branch-menu') && !!document.querySelector('.branch-anchor > button')?.textContent?.includes('feat/reconcile'), 'Remote branch checkout should update the branch and close the menu');
  assert(branchReceipt() === 'Checked out feat/reconcile (tracking mirror/feat/reconcile).', 'Remote branch receipt should announce only the checkout and tracking branch');
  await act(async () => { document.querySelector<HTMLButtonElement>('.branch-anchor > button')!.click(); });
  assert(document.querySelector('.branch-menu [data-branch-group="local"] .branch-menu-name')?.textContent === 'feat/reconcile',
    'Full branch menu must break equal usage counts in favor of the newest checkout');
  await localRow('fix/npe');
  await clickElement(await localAction('open-worktree'));
  assert((branchCallCount as number) === 2 && document.querySelector('.branch-anchor > button')?.textContent?.includes('fix/npe'), 'Go to worktree did not open the existing checkout');
  checks.push('Switch local branch, checkout remote tracking branch, preserve prompt/selection, and jump to occupied worktree');

  branchCallCount = 0;
  await mount(fixture('empty'), branches); await click('Open Local Repository…');
  await act(async () => { document.querySelector<HTMLButtonElement>('.branch-anchor > button')!.click(); });
  await localRow('feat/invoice');
  await clickElement(await localAction('checkout'));
  const backToBranches = document.querySelector<HTMLButtonElement>('.branch-inline-actions .branch-back-button');
  if (backToBranches) await clickElement(backToBranches);
  await harness.waitUntil(() => !document.querySelector('.branch-inline-actions, .branch-action-menu[data-open]'), 'The list is accessible while the Git request is pending');
  await localRow('fix/npe');
  await clickElement(await localAction('open-worktree'));
  const lateBranchSnapshot = repositoryReply(branchResponse.command!.requestId, nextReadSequence()).snapshot!;
  lateBranchSnapshot.worktrees[0].branch = 'feat/invoice';
  await act(async () => { branchResponse.finish!({ protocolVersion: 1, kind: 'branch', requestId: branchResponse.command!.requestId, target: branchResponse.command!.target, action: 'switchBranch', outcome: 'completed', snapshot: lateBranchSnapshot }); });
  assert(document.querySelector('.branch-anchor > button')?.textContent?.includes('fix/npe'), 'Late branch reply stole active worktree view');
  checks.push('Late branch reply updates only source worktree when view switched mid-flight');

  await mount(fixture('empty'), { ...reads, async execute(command) {
    if (command.kind === 'switchBranch') {
      throw new Error('The target branch also changes .env.dev. Handle your Local Keep edit in Git or your IDE first.');
    }
    if (command.kind !== 'openRepository' && command.kind !== 'refresh') return reads.execute(command);
    const reply = repositoryReply(command.requestId, nextReadSequence());
    if (command.kind === 'refresh') reply.target = command.target;
    reply.snapshot!.repository.localKeepPaths = ['.env.dev'];
    const tree = reply.snapshot!.worktrees[0];
    tree.files = [{ ...tree.files[0], id: 'env-dev', path: '.env.dev', localKeep: true }];
    return reply;
  } });
  await click('Open Local Repository…');
  await clickElement(document.querySelector<HTMLButtonElement>('.local-keep-header')!);
  await clickElement(document.querySelector<HTMLButtonElement>('.branch-anchor > button')!);
  await localRow('feat/invoice');
  await clickElement(await localAction('checkout'));
  const branchWarning = document.querySelector<HTMLButtonElement>('.action-footer [data-notice-tone="warning"] .footer-notice-trigger');
  const keptFile = document.querySelector<HTMLElement>('.local-keep-section [data-file-path=".env.dev"]');
  assert(branchWarning && branchWarning.textContent?.includes('Branch switch did not complete') && !document.querySelector('.footer-notice-details'),
    'A blocked switch must leave a collapsed warning in the footer');
  assert(keptFile && keptFile.getBoundingClientRect().bottom <= branchWarning.getBoundingClientRect().top,
    'The branch warning must not cover the Local Keep file row');
  assert(document.querySelector('.branch-anchor > button')?.textContent?.includes('feat/pay'), 'A blocked switch must not change the displayed branch');
  await click('Settings');
  assert(document.querySelector('.settings-global-error .form-result.warning')?.textContent?.includes('.env.dev'),
    'Settings must preserve the warning tone for a blocked branch switch');
  await click('Close Settings');
  await clickElement(branchWarning);
  assert(document.querySelector('.footer-notice-text')?.textContent?.includes('.env.dev'), 'The details must name the file that blocked the switch');
  await click('Dismiss notice');
  assert(!document.querySelector('.footer-notice-trigger'), 'Branch warning should be dismissible');
  checks.push('Blocked branch switch shows a dismissible footer warning with on-demand details');

  // 14. Per-project Editor & Commit Message Language isolation (`orders` vs `cli`) + C-Push forwarding:
  const isolatedOpenCalls: Extract<WorkbenchCommand, { kind: 'openFile' }>[] = [];
  const isolatedAiCalls: Extract<WorkbenchCommand, { kind: 'startAction' }>[] = [];
  let failOpen = false;
  const multiProjectState = fixture('typing');
  multiProjectState.worktrees = multiProjectState.worktrees.map((tree) => ({
    ...tree,
    files: tree.files.map((file) => ({ ...file, commitToken: `tok-${tree.worktreeId}-${file.id}` })),
  }));
  await mount(multiProjectState, {
    ...disconnectedBackend,
    async execute(command) {
      if (command.kind === 'openFile') {
        isolatedOpenCalls.push(command);
        if (failOpen) throw new Error(`Executable not found for ${command.editor}. Prompt and selection preserved.`);
        const reply: GitOpenFileReply = {
          protocolVersion: 1, kind: 'openFile', requestId: command.requestId, target: command.target,
          editor: command.editor, filePath: command.path ?? (command.line ? 'src/api/pay.ts' : 'src/service/Order.ts'),
          action: command.line ? 'goto' : 'stagedDiff', ...(command.line ? { line: command.line } : {}),
        };
        return reply;
      }
      if (command.kind === 'startAction' && command.profile === 'cpush') {
        isolatedAiCalls.push(command);
        return {
          protocolVersion: 2, kind: 'action', requestId: command.requestId,
          session: {
            runId: command.requestId, repositoryId: command.target.repositoryId, worktreeId: command.target.worktreeId,
            sessionId: command.target.sessionId, actionId: 'builtin:cpush', actionLabel: 'C-Push', profile: 'cpush',
            frozenScopeVersion: command.target.scopeVersion, modelId: command.modelId,
            frozenFileIds: command.fileIds, committedFileIds: [], skippedFileIds: [],
            status: 'done', summary: '', autoCollapse: true, canRetryRemaining: false, timeline: [], qaLog: [], commits: [], links: [],
            message: { id: `done-${command.requestId}`, kind: 'done', title: `Done (${command.commitLanguage})`, description: 'Done' },
          },
        };
      }
      return disconnectedBackend.execute(command);
    },
  });
  const orderRow = () => document.querySelector('[role="checkbox"][aria-label="Select src/service/Order.ts"]')!.closest<HTMLElement>('.file-row')!;
  await act(async () => {
    orderRow().querySelector<HTMLButtonElement>('.file-open')!.click();
  });
  assert(orderRow().classList.contains('is-selected') && !isolatedOpenCalls.at(0), 'Single-clicking file row must highlight row without launching IDE');
  await act(async () => {
    orderRow().querySelector<HTMLButtonElement>('.file-diff-link')!.click();
  });
  assert(isolatedOpenCalls.length === 1 && isolatedOpenCalls[0].editor === 'idea' && text().includes('Opened staged diff in IDEA: Order.ts'), 'Clicking right-side diff link did not open staged diff in IDEA');

  await click('Settings');
  assert(document.querySelector('.project-badge')?.textContent?.trim() === 'my-order-service', 'Settings project badge should show active repository name');
  await clickElement([...document.querySelectorAll<HTMLButtonElement>('[data-setting-group="editor"] button')].find((b) => b.textContent?.includes('RustRover'))!);
  await clickElement([...document.querySelectorAll<HTMLButtonElement>('[data-setting-group="commit-language"] button')].find((b) => b.textContent?.includes(zhLanguageLabel))!);
  await click('Close Settings');
  assert((document.querySelector('.file-hover')?.textContent ?? '').includes('RustRover Staged Diff'), 'orders hover label should switch to RustRover');
  await act(async () => {
    orderRow().querySelector<HTMLButtonElement>('.file-open')!.dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true, cancelable: true }),
    );
  });
  assert(isolatedOpenCalls.at(-1)?.editor === 'rustrover', 'Double-clicking file row should launch rustrover diff');
  await click('C-Push');
  assert(isolatedAiCalls.at(-1)?.kind === 'startAction' && isolatedAiCalls.at(-1)?.commitLanguage === 'zh' && isolatedAiCalls.at(-1)?.locale === 'en', 'orders C-Push should send commitLanguage: zh while keeping locale: en');

  await click('my-order-service');
  await clickElement([...document.querySelectorAll<HTMLButtonElement>('.repository-menu button')].find((b) => b.textContent?.includes('picket-cli'))!);
  await click('Settings');
  assert(
    document.querySelector('.project-badge')?.textContent?.trim() === 'picket-cli'
      && document.querySelector('[data-setting-group="editor"] button[aria-pressed="true"]')?.textContent?.includes('IntelliJ IDEA')
      && document.querySelector('[data-setting-group="commit-language"] button[aria-pressed="true"]')?.textContent?.includes('English'),
    'Second repository picket-cli must keep its own independent editor and commit language settings',
  );
  await clickElement([...document.querySelectorAll<HTMLButtonElement>('[data-setting-group="editor"] button')].find((b) => b.textContent?.includes('Cursor'))!);
  await click('Close Settings');
  assert((document.querySelector('.file-hover')?.textContent ?? '').includes('Cursor Staged Diff'), 'cli hover label should switch to Cursor');
  failOpen = true;
  await act(async () => {
    document.querySelector('[role="checkbox"][aria-label="Select src/service/Order.ts"]')!.closest('.file-row')!.querySelector<HTMLButtonElement>('.file-diff-link')!.click();
  });
  assert(isolatedOpenCalls.at(-1)?.editor === 'cursor' && text().includes('Executable not found for cursor'), 'cli file open should launch cursor and surface missing CLI error');
  failOpen = false;
  await click('C-Push');
  assert(isolatedAiCalls.at(-1)?.kind === 'startAction' && isolatedAiCalls.at(-1)?.commitLanguage === 'en', 'cli C-Push should send commitLanguage: en');

  await click('picket-cli');
  assert(document.querySelector('.repository-menu .repository-menu-name')?.textContent === 'picket-cli',
    'Full project picker must move a visited repository ahead of unused repositories');
  await clickElement([...document.querySelectorAll<HTMLButtonElement>('.repository-menu button')].find((b) => b.textContent?.includes('my-order-service'))!);
  assert((document.querySelector('.file-hover')?.textContent ?? '').includes('RustRover Staged Diff'), 'Switching back to orders must retain RustRover');
  await click('C-Push');
  assert(isolatedAiCalls.at(-1)?.kind === 'startAction' && isolatedAiCalls.at(-1)?.commitLanguage === 'zh', 'Switching back to orders must retain commitLanguage: zh');
  checks.push('External IDE launch, per-project Editor & Commit Message Language isolation across repositories');

  // 15. Cross-restart v2 persistence of per-project settings, prompts, selections, and installedEditors filtering:
  const savedRequests: WorkbenchSaveRequest[] = [];
  const restoredOrders = repositorySnapshot(1);
  const restoredCli = repositorySnapshot(1);
  restoredCli.repository = {
    id: 'cli',
    name: 'picket-cli',
    branches: [{ name: 'main', worktreeId: 'cli-tree' }],
    remoteBranches: [],
  };
  restoredCli.activeWorktreeId = 'cli-tree';
  restoredCli.worktrees = [{
    ...restoredCli.worktrees[0],
    repositoryId: 'cli',
    worktreeId: 'cli-tree',
    label: 'cli',
    branch: 'main',
  }];
  await act(async () => {
    root.render(createElement(Workbench, {
      key: nextKey(),
      backend: {
        ...reads,
        async loadWorkbenchState(): Promise<WorkbenchRestoreReply> {
          return {
            protocolVersion: 2,
            writerId: 11,
            locale: 'en',
            editor: 'vscode',
            defaultCommitLanguage: 'en',
            repositorySettings: [
              { repositoryId: 'orders', editor: 'rustrover', commitLanguage: 'zh' },
              { repositoryId: 'cli', editor: 'cursor', commitLanguage: 'en' },
            ],
            activeWorktreeId: 'pay-tree',
            emptyPrompt: '',
            snapshots: [restoredOrders, restoredCli],
            warning: null,
            worktrees: [{
              repositoryId: 'orders',
              worktreeId: 'pay-tree',
              promptText: 'Restored extra instruction after restart',
              selectedIds: ['order'],
              scopeVersion: 'stale-before-restart',
              tab: 'commit',
            }],
          };
        },
        async saveWorkbenchState(request) { savedRequests.push(request); },
      },
    }));
  });
  await tick();
  promptArea = document.querySelector<HTMLTextAreaElement>('.prompt-textarea')!;
  assert(promptArea.value === 'Restored extra instruction after restart', 'Cold restart did not restore v2 promptText');
  assert(checkboxState(document.querySelector('[aria-label="Select src/service/Order.ts"]')) === 'true' && checkboxState(document.querySelector('[aria-label="Select src/api/pay.ts"]')) === 'false', 'Cold restart did not restore saved file selection');
  assert(savedRequests.length === 0, 'Unmodified cold hydration must not immediately rewrite disk');
  await click('Settings');
  assert(
    document.querySelector<HTMLButtonElement>('[data-setting-group="editor"] button[aria-pressed="true"]')?.textContent?.includes('RustRover')
      && document.querySelector<HTMLButtonElement>('[data-setting-group="commit-language"] button[aria-pressed="true"]')?.textContent?.includes(zhLanguageLabel),
    'Cold restart did not restore orders per-project editor and commitLanguage',
  );
  await click('WebStorm'); await click('Close Settings');
  await act(async () => { document.querySelector<HTMLInputElement>('[aria-label="Select src/api/pay.ts"]')!.click(); });
  assert(
    savedRequests.length >= 2
      && savedRequests.every((save) => save.writerId === 11)
      && savedRequests.at(-1)?.repositorySettings?.find((item) => item.repositoryId === 'orders')?.editor === 'webstorm'
      && savedRequests.at(-1)?.repositorySettings?.find((item) => item.repositoryId === 'cli')?.editor === 'cursor'
      && savedRequests.at(-1)?.worktrees[0].selectedIds.includes('pay'),
    'Changing per-project editor and selection did not persist updated repositorySettings while preserving other repositories',
  );
  checks.push('Cold-restart v2 hydration and persistence of per-project settings, prompts, and selections');
  await checkWorkbenchReconnect(harness);

  await act(async () => {
    root.render(createElement(Workbench, {
      key: nextKey(),
      backend: {
        ...reads,
        async loadWorkbenchState(): Promise<WorkbenchRestoreReply> {
          return {
            protocolVersion: 2, editor: 'cursor', installedEditors: ['idea', 'rustrover', 'webstorm'],
            activeWorktreeId: null, emptyPrompt: '', snapshots: [], worktrees: [], warning: null,
          };
        },
      },
    }));
  });
  await tick();
  await click('Settings');
  const gridText = document.querySelector('[data-setting-group="editor"]')?.textContent ?? '';
  assert(
    gridText.includes('IntelliJ IDEA') && gridText.includes('RustRover') && gridText.includes('WebStorm')
      && !gridText.includes('VS Code') && !gridText.includes('Cursor')
      && document.querySelector<HTMLButtonElement>('[data-setting-group="editor"] button[aria-pressed="true"]')?.textContent?.includes('IntelliJ IDEA'),
    'Installed editor detection did not hide uninstalled editors or fall back from uninstalled preference',
  );
  assert(document.querySelector('.settings-subheading [role="status"]')?.textContent === 'Cursor unavailable',
    'Settings should identify a missing preferred editor beside the installed fallback');
  await click('WebStorm');
  assert(!document.querySelector('.settings-subheading [role="status"]'), 'Selecting an installed editor should clear the warning');
  await act(async () => {
    root.render(createElement(Workbench, {
      key: nextKey(),
      backend: {
        ...reads,
        async loadWorkbenchState(): Promise<WorkbenchRestoreReply> {
          return {
            protocolVersion: 2, editor: 'idea', installedEditors: [],
            activeWorktreeId: null, emptyPrompt: '', snapshots: [], worktrees: [], warning: null,
          };
        },
      },
    }));
  });
  await tick();
  await click('Settings');
  assert(
    !document.querySelector('[data-setting-group="editor"]')
      && document.querySelector('.settings-empty-inline [data-slot="empty-description"]')?.textContent === 'No supported editors detected',
    'Zero installed editors did not render empty state',
  );
  checks.push('Dynamic installed IDE filtering, fallback, and zero-editor empty state');

  // 16. API key redaction, rich message_user Direction 2 sheet (all 7 blocks + XSS safety + clean-tree IDE jump + fullHeight + dismissal):
  const richOpenCalls: Extract<WorkbenchCommand, { kind: 'openFile' }>[] = [];
  const richState = fixture('rich-card');
  // Also verify clean working tree allows jumping from findings & files blocks via direct `path` + `line`:
  richState.worktrees[0].files = [];
  richState.worktrees[0].selectedIds = [];
  richState.worktrees[0].messages[0].card!.blocks!.unshift(
    {
      type: 'markdown',
      content: 'Checked **4 files** with `dcr` and [PR #128](https://github.com/acme/orders/pull/128). <img src=x onerror=alert(1)>',
    },
    {
      type: 'callout',
      tone: 'warning',
      title: 'Attention',
      content: 'One high-risk finding blocks release.',
    },
    {
      type: 'callout',
      tone: 'success',
      content: 'Checks completed.',
    },
  );
  await mount(richState, {
    ...disconnectedBackend,
    async testModel(input) {
      const secret = 'apiKey' in input ? input.apiKey : '';
      throw new Error(`Upstream auth error: Bearer ${secret} rejected`);
    },
    async execute(command) {
      if (command.kind === 'openFile') {
        richOpenCalls.push(command);
        return {
          protocolVersion: 1,
          kind: 'openFile',
          requestId: command.requestId,
          target: command.target,
          editor: command.editor,
          filePath: command.path ?? 'src/api/pay.ts',
          action: 'goto',
          ...(command.line ? { line: command.line } : {}),
        } satisfies GitOpenFileReply;
      }
      return disconnectedBackend.execute(command);
    },
  });
  await click('Settings'); await openSettingsTab('models'); await click('Provider');
  const keyField = document.querySelector<HTMLInputElement>('.model-form input[type="password"]')!;
  type(keyField, 'sk-form-secret-5566'); await tick();
  await click('Test Connection');
  assert(text().includes('[REDACTED]') && !text().includes('sk-form-secret-5566'), 'Model form error leaked plaintext API key');
  await click('Cancel'); await click('Close Settings');

  assert(
    !!document.querySelector('.d2-sheet.tone-warning')
      && !!document.querySelector('.d2-md strong')
      && !document.querySelector('.d2-md img')
      && text().includes('<img src=x onerror=alert(1)>')
      && !!document.querySelector('.d2-callout.is-warning[data-slot="alert"][role="note"]')
      && document.querySelector('.d2-callout.is-success[data-slot="alert"][role="status"]')?.textContent === 'Checks completed.'
      && document.querySelectorAll('.d2-fact-seg').length === 4
      && document.querySelectorAll('.d2-group-row.is-clickable').length === 2
      && document.querySelectorAll('.d2-sev-tag[data-slot="badge"]').length === 2
      && document.querySelectorAll('.d2-checklist-row').length === 2
      && [...document.querySelectorAll('.d2-checklist-row .d2-sr-only')].map((node) => node.textContent?.trim()).join(',') === 'Passed,Warning'
      && !document.querySelector('.d2-code-well pre'),
    'Direction 2 MessageDock must render all 7 safe blocks (with >8-line code collapsed by default and zero raw HTML execution)',
  );
  // Click finding row on clean tree -> invokes openFile with direct `path` and `line` (no fileId needed):
  await clickElement(document.querySelector<HTMLButtonElement>('.d2-group-row.is-clickable[data-finding-path="src/api/pay.ts"]')!);
  assert(
    richOpenCalls.length === 1
      && richOpenCalls[0].path === 'src/api/pay.ts'
      && richOpenCalls[0].line === 46
      && richOpenCalls[0].fileId === undefined
      && text().includes('Jumped to pay.ts:46 in IDEA'),
    'Clicking findings row in MessageDock must jump to path:line in IDE even on a clean working tree',
  );
  await click('Settings');
  assert(!document.querySelector('.settings-global-error'), 'A successful IDE jump must not appear as a Settings error');
  await click('Close Settings');
  // Toggle skipped files disclosure:
  const skippedToggle = document.querySelector<HTMLButtonElement>('.d2-skipped-wrap .d2-skipped-toggle')!;
  await clickElement(skippedToggle);
  assert(skippedToggle.getAttribute('aria-expanded') === 'true' && text().includes('pnpm-lock.yaml'), 'Skipped files disclosure did not reveal skipped lockfile reason');
  // Expanding from the code toolbar must still work with its keyboard tooltip.
  const expandCode = document.querySelector<HTMLButtonElement>('.d2-code-bar .d2-code-title-btn')!;
  assert(document.querySelectorAll('.d2-code-bar button').length === 2 && expandCode.getAttribute('aria-expanded') === 'false'
    && expandCode.textContent?.includes('10 lines'), 'Code has a single named disclosure and a separate Copy button');
  await act(async () => { expandCode.focus(); });
  await harness.waitUntil(
    () => document.querySelector('[data-slot="tooltip-content"][data-open]')?.textContent === 'Expand',
    'focused code disclosure shows its tooltip',
  );
  await clickElement(expandCode);
  assert(
    document.querySelector('.d2-code-well pre')?.textContent?.includes('line 10')
      && expandCode.getAttribute('aria-expanded') === 'true'
      && !document.querySelector('[data-slot="tooltip-content"][data-open]'),
    'The code control must expand the preview and dismiss its tooltip',
  );
  const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const copied: string[] = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    async writeText(content: string) { copied.push(content); if (copied.length === 1) throw new Error('Clipboard unavailable'); },
  } });
  try {
    const copy = document.querySelector<HTMLButtonElement>('.d2-code-bar [aria-label="Copy"]')!;
    const announcement = document.querySelector('.d2-code-bar [aria-live="polite"]')!;
    await clickElement(copy);
    assert(announcement.textContent === 'Could not copy the code.' && !copy.disabled, 'A rejected clipboard write is not reported as copied');
    await act(async () => { copy.click(); copy.click(); });
    assert(copied.length === 2 && copied[1] === document.querySelector('.d2-code-well pre')?.textContent
      && announcement.textContent?.trim() === 'Copied' && expandCode.getAttribute('aria-expanded') === 'true',
    'Copy must announce success only after writing the exact code without collapsing it');
  } finally {
    if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
  // Click files block pill -> invokes openFile with direct path/line:
  await clickElement(document.querySelector<HTMLButtonElement>('.d2-blocks .d2-pill')!);
  assert((richOpenCalls.length as number) === 2 && richOpenCalls[1]?.path === 'src/api/pay.ts' && richOpenCalls[1]?.line === 46, 'Clicking files block pill did not trigger openFile path jump');
  // Trace details collapse by default when card blocks exist, and expand on click:
  assert(!document.querySelector('[aria-label="Session execution steps"]'), 'Trace timeline should stay collapsed by default when card has structured blocks');
  await clickElement(document.querySelector<HTMLButtonElement>('.d2-trace-disclosure .d2-skipped-toggle')!);
  assert(document.querySelector('[aria-label="Session execution steps"] .timeline-step .d2-sr-only')?.textContent?.trim() === 'Completed',
    'Clicking Details must reveal the session timeline and a localized status beside the dot');
  // No bulky Got it button; top-right × dismisses completed card cleanly:
  assert(![...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Got it'), 'Direction 2 sheet must not render legacy bottom Got it button');
  await click('Dismiss completed notice');
  assert(!document.querySelector('.message-expanded') && !document.querySelector('.message-collapsed'), 'Top-right dismiss icon must dismiss rich card cleanly');
  checks.push('API key redaction, Direction 2 MessageDock with all 7 safe blocks, clean-tree findings/files IDE jump, collapsible code/trace, and header dismissal');

  // 17. M4 C-Push frozen scope and instructions, step pause/retry, and Q&A log:
  const cPushSub: { receive?: (event: WorkbenchEvent) => void } = {};
  const cPushCmds: WorkbenchCommand[] = [];
  const cPushState = fixture('typing');
  cPushState.worktrees[0].files = cPushState.worktrees[0].files.map((file) => ({ ...file, commitToken: `tok-${file.id}` }));
  let resolveInitialCPush: ((reply: Awaited<ReturnType<WorkbenchBackend['execute']>>) => void) | undefined;
  const liveAnswers: Parameters<NonNullable<WorkbenchBackend['respondActionQuestion']>>[0][] = [];
  await mount(cPushState, {
    ...disconnectedBackend,
    subscribe(receive) { cPushSub.receive = receive; return () => { cPushSub.receive = undefined; }; },
    async respondActionQuestion(answer) {
      liveAnswers.push(answer);
      const command = cPushCmds[0];
      if (command.kind !== 'startAction') return false;
      resolveInitialCPush!({
        protocolVersion: 2, kind: 'action', requestId: command.requestId,
        session: {
          runId: answer.runId, repositoryId: command.target.repositoryId, worktreeId: command.target.worktreeId,
          sessionId: command.target.sessionId, actionId: 'builtin:cpush', actionLabel: 'C-Push', profile: 'cpush',
          frozenScopeVersion: command.target.scopeVersion, modelId: 'test-claude',
          frozenFileIds: ['order', 'pay', 'retry', 'release'], committedFileIds: ['order', 'pay', 'retry'], skippedFileIds: [],
          status: 'needsDecision', activity: { kind: 'needsDecision', decision: 'remainingCommits' }, summary: '', canRetryRemaining: true, links: [],
          timeline: [
            { state: 'done', label: 'Commit 1/2: a3f91c2 feat(order): add idempotency lock' },
            { state: 'failed', label: 'Commit 2/2 paused: docs: update release notes' },
          ],
          qaLog: [{ questionId: 'q-m4', question: 'Include release notes in this commit?', answer: 'Commit separately & push together' }],
          commits: [{ oid: 'a3f91c2000', shortOid: 'a3f91c2', title: 'feat(order): add idempotency lock', branch: 'feat/pay', fileIds: ['order', 'pay', 'retry'] }],
          message: {
            id: 'err-step-2', kind: 'error', title: 'Completed 1/2 commits; commit 2 paused', scope: 'Commit 2/2',
            description: 'Commit hook rejected commit 2. Landed commits are preserved; retry remaining steps after fixing.',
            commits: [{ hash: 'a3f91c2', title: 'feat(order): add idempotency lock' }],
            options: [
              { id: 'option-144', recoveryAction: { kind: 'retryRemainingCommits' }, label: 'Retry Remaining Commits', recommended: true },
              { id: 'option-145', recoveryAction: { kind: 'dismissSession' }, label: 'Keep Completed Commits' },
            ],
          },
        },
      });
      return true;
    },
    async execute(command) {
      cPushCmds.push(command);
      if (command.kind === 'startAction' && command.profile === 'cpush') {
        return new Promise((resolve) => { resolveInitialCPush = resolve; });
      }
      if (command.kind === 'runRecovery') {
        return {
          protocolVersion: 2, kind: 'action', requestId: command.requestId,
          session: {
            runId: command.runId!, repositoryId: command.target.repositoryId, worktreeId: command.target.worktreeId,
            sessionId: command.target.sessionId, actionId: 'builtin:cpush', actionLabel: 'C-Push', profile: 'cpush',
            frozenScopeVersion: command.target.scopeVersion, modelId: 'test-claude',
            frozenFileIds: ['order', 'pay', 'retry', 'release'], committedFileIds: ['order', 'pay', 'retry', 'release'], skippedFileIds: [],
            status: 'done', summary: '', canRetryRemaining: false, links: [],
            timeline: [
              { state: 'done', label: 'Commit 1/2: a3f91c2 feat(order): add idempotency lock' },
              { state: 'done', label: 'Commit 2/2: b84d120 docs: update release notes' },
            ],
            qaLog: [{ questionId: 'q-m4', question: 'Include release notes in this commit?', answer: 'Commit separately & push together' }],
            commits: [
              { oid: 'a3f91c2000', shortOid: 'a3f91c2', title: 'feat(order): add idempotency lock', branch: 'feat/pay', fileIds: ['order', 'pay', 'retry'] },
              { oid: 'b84d120000', shortOid: 'b84d120', title: 'docs: update release notes', branch: 'feat/pay', fileIds: ['release'] },
            ],
            message: {
              id: 'done-m4', kind: 'done', title: 'Completed 2 local split commits', scope: 'feat/pay',
              description: 'Unselected lockfile and unstaged drafts remain untouched.',
              commits: [{ hash: 'a3f91c2', title: 'feat(order): add idempotency lock' }, { hash: 'b84d120', title: 'docs: update release notes' }],
            },
          },
        };
      }
      return disconnectedBackend.execute(command);
    },
  });
  await click('C-Push');
  assert(cPushCmds.length === 1 && cPushCmds[0].kind === 'startAction' && cPushCmds[0].profile === 'cpush' && cPushCmds[0].selections?.length === 4, 'C-Push omitted per-file commitTokens');
  const startedCmd = cPushCmds[0];
  await click('Collapse Message');
  assert(!document.querySelector('.prompt-footer-toggle') && document.querySelector<HTMLTextAreaElement>('.prompt-textarea')?.readOnly
    && document.querySelector<HTMLButtonElement>('.prompt-box .icon-button')?.disabled, 'A draft awaiting confirmation must be locked');
  const instructions = () => document.querySelector('.run-instructions-text')?.textContent;
  await act(async () => { document.querySelector<HTMLInputElement>('[aria-label="Select pnpm-lock.yaml"]')!.click(); });
  await act(async () => {
    const question = releaseQuestion();
    cPushSub.receive!({ type: 'actionProgress', progress: {
      protocolVersion: 2,
      session: {
        runId: startedCmd.requestId, repositoryId: startedCmd.target.repositoryId, worktreeId: startedCmd.target.worktreeId,
        sessionId: startedCmd.target.sessionId, actionId: 'builtin:cpush', actionLabel: 'C-Push', profile: 'cpush',
        frozenScopeVersion: startedCmd.target.scopeVersion, modelId: 'test-claude',
        frozenFileIds: ['order', 'pay', 'retry', 'release'], committedFileIds: [], skippedFileIds: [],
        status: 'needsDecision', summary: '', canRetryRemaining: false, links: [],
        timeline: [{ state: 'done', label: 'Froze scope for 4 selected files' }, { state: 'active', label: 'Waiting for decision: Include release notes in this commit?' }],
        qaLog: [], commits: [],
        pendingCallId: 'call-m4',
        message: { ...question, id: 'q-m4', options: undefined, questionnaire: { questions: [{
          id: 'q-m4', header: 'Release notes', question: question.title,
          options: question.options!.map((option) => ({ ...option, description: '' })),
        }] } },
      },
    } });
  });
  assert(instructions() === startedCmd.extraPrompt && !document.querySelector('.prompt-textarea, .prompt-footer-toggle'),
    'The question must show the frozen instructions without reopening the editor');
  await click('Collapse Message');
  assert(button('View Request'), 'needsDecision status did not sync to the footer details button');
  await click('View Request');
  assert(cPushCmds.length === 1 && !!document.querySelector('.message-expanded'), 'Clicking resume button must expand dock rather than starting a second C-Push');
  const split = document.querySelector<HTMLButtonElement>('.d2-opt-btn[data-option-id="split"]');
  assert(split && split.textContent?.includes('Commit separately & push together'), 'The original split option must remain available');
  await clickElement(split);
  assert(liveAnswers.length === 1 && liveAnswers[0].runId === startedCmd.requestId && liveAnswers[0].callId === 'call-m4'
    && liveAnswers[0].response.answers[0].selectedOptionIds[0] === 'split' && cPushCmds.length === 1,
    'A live answer must resume the original tool call, not select an upstream');
  assert(text().includes('Completed 1/2 commits; commit 2 paused') && !!document.querySelector('[aria-label="Session execution steps"]'), 'Paused step state or timeline did not render');
  await click('Retry Remaining Commits');
  const firstRespond = cPushCmds[1];
  assert(firstRespond?.kind === 'runRecovery' && firstRespond.action.kind === 'retryRemainingCommits'
    && firstRespond.runId === startedCmd.requestId && firstRespond.target.scopeVersion === startedCmd.target.scopeVersion,
    'Mid-run checkbox toggle mutated frozen C-Push target');
  assert(text().includes('Completed 2 local split commits') && text().includes('b84d120') && !!document.querySelector('[aria-label="Session Q&A log"]'), 'Retrying remaining steps did not finish or omitted Q&A log');
  assert(instructions() === startedCmd.extraPrompt && !!document.querySelector('.prompt-footer-toggle:not(.has-text)')
    && !document.querySelector('.prompt-textarea, .run-instructions .d2-skipped-toggle'),
    'Retry must preserve the read-only original on success without refilling the editor or offering reuse');
  checks.push('M4 C-Push scope and instruction freeze, live question, partial-step retry, and Q&A log');

  // 18. M5 Pull & Rebase, C-Push push-failure prompt preservation + retry-push-only, manual IDE merge, and focus reconciliation:
  const m5Sub: { receive?: (event: WorkbenchEvent) => void } = {};
  const m5Cmds: WorkbenchCommand[] = [];
  let reconcileCalls = 0;
  let pullFails = true;
  const assistanceTurns: Extract<WorkbenchCommand, { kind: 'startAction' }>[] = [];
  let pullCreatesConflict = false;
  const m5InitState = fixture('empty');
  m5InitState.connections = [{ id: 'conn-anthropic', name: 'Anthropic', provider: 'anthropic', keyHint: 'sk-a…test' }];
  m5InitState.models = [{ id: 'test-claude', connectionId: 'conn-anthropic', name: 'Claude Sonnet 4', provider: 'anthropic', modelId: 'claude-sonnet-4-20250514' }];
  m5InitState.activeModelId = 'test-claude';
  await mount(m5InitState, {
    ...reads,
    subscribe(receive) { m5Sub.receive = receive; return () => { m5Sub.receive = undefined; }; },
    async reconcileSession(target) {
      reconcileCalls++;
      const pushedSnap = repositoryReply(`reconcile-${reconcileCalls}`, nextReadSequence()).snapshot!;
      pushedSnap.worktrees[0].remote = { kind: 'tracked', branch: 'mirror/feat/pay', ahead: 0, behind: 0, localOnly: false };
      m5Sub.receive?.({
        type: 'actionProgress',
        progress: {
          protocolVersion: 2,
          repositorySnapshot: pushedSnap,
          session: {
            runId: 'conflict-run-1', repositoryId: target.repositoryId, worktreeId: target.worktreeId,
            sessionId: target.sessionId, actionId: 'builtin:pull-rebase', actionLabel: 'Pull & Rebase', profile: 'pullRebase',
            frozenScopeVersion: target.scopeVersion, modelId: 'test-claude',
            frozenFileIds: [], committedFileIds: [], skippedFileIds: [],
            status: 'done', summary: '', autoCollapse: true, canRetryRemaining: false, links: [],
            timeline: [{ state: 'done', label: 'Detected merge and push completed in terminal to mirror/feat/pay' }],
            qaLog: [], commits: [],
            message: { id: 'reconciled-done', kind: 'done', title: 'Detected merge and push completed in terminal', description: 'Local and remote HEAD match.' },
          },
        },
      });
    },
    async execute(command) {
      m5Cmds.push(command);
      if (command.kind === 'startAction' && command.profile === 'assistance') {
        assistanceTurns.push(command);
        return {
          protocolVersion: 2, kind: 'action', requestId: command.requestId,
          session: {
            runId: command.requestId, repositoryId: command.target.repositoryId, worktreeId: command.target.worktreeId,
            sessionId: command.target.sessionId, actionId: command.action!.id, actionLabel: command.action!.label, profile: command.profile,
            frozenScopeVersion: command.target.scopeVersion, modelId: command.modelId, frozenFileIds: [], committedFileIds: [],
            skippedFileIds: [], status: 'done', summary: 'Check the VPN.', canRetryRemaining: false, links: [],
            timeline: [], qaLog: [], commits: [], message: { id: command.requestId, kind: 'done', title: 'Network diagnosis', description: 'Check the VPN.' },
          },
        };
      }
      if (command.kind === 'runRecovery' && command.action.kind === 'pullRebase') {
        if (pullFails) throw new Error('Cannot connect to remote mirror.');
        const pullSnap = repositoryReply(command.requestId, nextReadSequence()).snapshot!;
        if (pullCreatesConflict) {
          return {
            protocolVersion: 2, kind: 'action', requestId: command.requestId, repositorySnapshot: pullSnap,
            session: {
              runId: 'conflict-run-1', repositoryId: command.target.repositoryId, worktreeId: command.target.worktreeId,
              sessionId: command.target.sessionId, actionId: 'builtin:pull-rebase', actionLabel: 'Pull & Rebase', profile: 'pullRebase',
              frozenScopeVersion: command.target.scopeVersion, modelId: 'test-claude',
              frozenFileIds: [], committedFileIds: [], skippedFileIds: [],
              status: 'conflict', summary: '', canRetryRemaining: false, links: [],
              timeline: [{ state: 'failed', label: 'Rebase conflict on src/service/Order.ts' }],
              qaLog: [], commits: [],
              message: {
                id: 'conflict-msg-1', kind: 'conflict', title: 'Merge conflict while syncing remote changes', scope: 'mirror/feat/pay',
                description: 'Choose a merge strategy; Agent never modifies conflicted files without authorization.',
                files: [{ id: 'order', label: 'src/service/Order.ts', badge: 'Conflict' }],
                options: [
                  { id: 'option-146', recoveryAction: { kind: 'manualMerge' }, label: 'Merge Manually', recommended: true },
                  { id: 'option-147', recoveryAction: { kind: 'abortRebase' }, label: 'Abort Rebase' },
                ],
              },
            },
          };
        }
        pullSnap.worktrees[0].remote = { kind: 'tracked', branch: 'mirror/feat/pay', ahead: 2, behind: 0, localOnly: false };
        return {
          protocolVersion: 2, kind: 'action', requestId: command.requestId, repositorySnapshot: pullSnap,
          session: {
            runId: command.requestId, repositoryId: command.target.repositoryId, worktreeId: command.target.worktreeId,
            sessionId: command.target.sessionId, actionId: 'builtin:pull-rebase', actionLabel: 'Pull & Rebase', profile: 'pullRebase',
            frozenScopeVersion: command.target.scopeVersion, modelId: 'test-claude',
            frozenFileIds: [], committedFileIds: [], skippedFileIds: [],
            status: 'idle', summary: '', message: null, canRetryRemaining: false, timeline: [], qaLog: [], commits: [], links: [],
          },
        };
      }
      if (command.kind === 'startAction' && command.profile === 'cpush') {
        const localCommittedSnap = repositoryReply(command.requestId, nextReadSequence()).snapshot!;
        localCommittedSnap.worktrees[0].remote = { kind: 'tracked', branch: 'mirror/feat/pay', ahead: 3, behind: 0, localOnly: true };
        localCommittedSnap.worktrees[0].files = localCommittedSnap.worktrees[0].files.filter((f) => f.id !== 'retry');
        return {
          protocolVersion: 2, kind: 'action', requestId: command.requestId, repositorySnapshot: localCommittedSnap,
          session: {
            runId: command.requestId, repositoryId: command.target.repositoryId, worktreeId: command.target.worktreeId,
            sessionId: command.target.sessionId, actionId: 'builtin:cpush', actionLabel: 'C-Push', profile: 'cpush',
            frozenScopeVersion: command.target.scopeVersion, modelId: command.modelId,
            frozenFileIds: command.fileIds, committedFileIds: command.fileIds, skippedFileIds: [],
            status: 'pushFailed', summary: '', canRetryRemaining: false, links: [],
            timeline: [
              { state: 'done', label: 'Local commit c9012ab: feat(order): commit and push' },
              { state: 'failed', label: 'Push to mirror/feat/pay failed' },
            ],
            qaLog: [],
            commits: [{ oid: 'c9012ab000', shortOid: 'c9012ab', title: 'feat(order): commit and push', branch: 'feat/pay', fileIds: command.fileIds }],
            message: {
              id: 'push-err-1', kind: 'pushFailed', title: 'Committed locally, push failed', scope: 'mirror/feat/pay',
              description: 'Local commit preserved; Retry Push only pushes existing commits.',
              commits: [{ hash: 'c9012ab', title: 'feat(order): commit and push' }],
              options: [
                { id: 'option-148', recoveryAction: { kind: 'retryPush' }, label: 'Retry Push', recommended: true },
                { id: 'option-149', recoveryAction: { kind: 'dismissSession' }, label: 'Keep Local' },
              ],
            },
          },
        };
      }
      if (command.kind === 'runRecovery') {
        if (command.action.kind === 'retryPush') {
          const pushedSnap = repositoryReply(command.requestId, nextReadSequence()).snapshot!;
          pushedSnap.worktrees[0].remote = { kind: 'tracked', branch: 'mirror/feat/pay', ahead: 0, behind: 0, localOnly: false };
          return {
            protocolVersion: 2, kind: 'action', requestId: command.requestId, repositorySnapshot: pushedSnap,
            session: {
              runId: command.runId!, repositoryId: command.target.repositoryId, worktreeId: command.target.worktreeId,
              sessionId: command.target.sessionId, actionId: 'builtin:cpush', actionLabel: 'C-Push', profile: 'cpush',
              frozenScopeVersion: command.target.scopeVersion, modelId: 'test-claude',
              frozenFileIds: ['order', 'retry'], committedFileIds: ['order', 'retry'], skippedFileIds: [],
              status: 'done', activity: { kind: 'done', outcome: 'pushed', clearPrompt: true }, summary: '', canRetryRemaining: false, links: [],
              timeline: [{ state: 'done', label: '1 commit pushed to mirror/feat/pay' }],
              qaLog: [],
              commits: [{ oid: 'c9012ab000', shortOid: 'c9012ab', title: 'feat(order): commit and push', branch: 'feat/pay', fileIds: ['order', 'retry'] }],
              message: { id: 'push-done-1', kind: 'done', title: '1 commit pushed to mirror/feat/pay', description: 'Remote push completed.' },
            },
          };
        }
        return {
          protocolVersion: 2, kind: 'action', requestId: command.requestId,
          session: {
            runId: command.runId!, repositoryId: command.target.repositoryId, worktreeId: command.target.worktreeId,
            sessionId: command.target.sessionId, actionId: 'builtin:pull-rebase', actionLabel: 'Pull & Rebase', profile: 'pullRebase',
            frozenScopeVersion: command.target.scopeVersion, modelId: 'test-claude',
            frozenFileIds: [], committedFileIds: [], skippedFileIds: [],
            status: 'waitingManual', summary: '', canRetryRemaining: false, links: [],
            timeline: [{ state: 'active', label: 'Waiting for manual merge in external IDE…' }],
            qaLog: [], commits: [],
            message: {
              id: 'waiting-manual-1', kind: 'waitingManual', title: 'Waiting for manual merge in IDE',
              description: 'Refocusing Picket after resolving conflicts automatically reconciles Git and remote state.',
              files: [{ id: 'order', label: 'src/service/Order.ts', badge: 'Conflict' }],
            },
          },
        };
      }
      return reads.execute(command);
    },
  });
  await click('Open Local Repository…');
  await click('Sync Status');
  assert(document.querySelector('.remote-status-info')?.textContent?.includes('2 commits to push · 1 remote commit to pull · Based on local records'), 'Sync status should explain both counts and show the data source without hovering');
  const remoteTarget = document.querySelector('.remote-status-target')!;
  const remoteBranchName = remoteTarget.querySelector('.remote-status-branch')!;
  assert(
    getComputedStyle(remoteBranchName).fontSize === getComputedStyle(button('Pull & Rebase')).fontSize
      && Math.abs(remoteTarget.firstElementChild!.getBoundingClientRect().top - remoteBranchName.getBoundingClientRect().top) < 4,
    'A short remote branch name should share the label row and use the same font size as the pull action',
  );
  await click('Pull & Rebase');
  assert(document.querySelector('.message-expanded')?.textContent?.includes('Cannot connect to remote mirror.')
    && !document.querySelector('.footer-notice-details, .footer-notice-trigger'),
    'An explicit pull failure must show the original reason in the Message Sheet, not a second footer notice');
  const pulls = () => m5Cmds.flatMap((c) => c.kind === 'runRecovery' && c.action.kind === 'pullRebase' ? [c.requestId] : []);
  assert(pulls().length === 1 && !assistanceTurns.length, 'Showing a failure must neither retry nor start Pi');
  const assist = button('Let Picket handle it');
  await act(async () => { assist.click(); assist.click(); });
  const firstTurn = assistanceTurns[0];
  assert(assistanceTurns.slice().length === 1 && firstTurn?.action?.prompt.includes('Cannot connect to remote mirror.')
    && firstTurn.action.prompt.includes('mirror/feat/pay') && firstTurn.target.worktreeId === 'pay-tree'
    && !firstTurn.selections?.length && !firstTurn.fileIds.length && !firstTurn.extraPrompt && !firstTurn.resumeFromRunId
    && text().includes('Check the VPN.'), 'The problem must start one fresh, unselected Pi session with the failed operation and target');
  type(document.querySelector<HTMLInputElement>('.d2-composer input')!, 'What can I check locally?');
  await clickElement(document.querySelector<HTMLButtonElement>('.d2-send-btn')!);
  assert(assistanceTurns[1]?.resumeFromRunId === firstTurn.requestId && assistanceTurns[1].followUpPrompt === 'What can I check locally?'
    && !assistanceTurns[1].fileIds.length && pulls().length === 1, 'Follow-up must continue the assistance session without a scripted retry');
  await click('Collapse Message');
  await click('Sync Status');
  await click('Pull & Rebase');
  await click('I’ll handle it manually');
  assert(!document.querySelector('.message-expanded') && assistanceTurns.slice().length === 2, 'Manual handling closes the failure without starting Pi');
  pullFails = false;
  await click('Sync Status');
  await click('Pull & Rebase');
  assert(text().includes('Pull & rebase complete') && text().includes('↓ 0'), 'Pull & Rebase completion did not update behind count');
  await click('Sync Status');
  assert(document.querySelector('.remote-status-info')?.textContent?.includes('2 commits to push') && !text().includes('Based on local records'), 'Network-synced remote should show the new counts without the local-only label');
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });

  await act(async () => {
    document.querySelector<HTMLInputElement>('[aria-label="Select src/api/pay.ts"]')!.click();
    document.querySelector<HTMLInputElement>('[aria-label="Select RELEASE_NOTES.md"]')!.click();
    document.querySelector<HTMLInputElement>('[aria-label="Select pnpm-lock.yaml"]')!.click();
  });
  await click('+ Prompt');
  const m5Prompt = document.querySelector<HTMLTextAreaElement>('.prompt-textarea')!;
  type(m5Prompt, 'keep staged hunk atomic'); await tick();
  m5Prompt.blur();
  await click('C-Push');
  assert(text().includes('Committed locally, push failed') && text().includes('c9012ab') && button('Retry Push'), 'Push failure did not surface preserved local commit or Retry Push');
  assert(instructions() === 'keep staged hunk atomic' && !document.querySelector('.prompt-textarea, .prompt-footer-toggle'),
    'Push failure must retain the instructions on the task, not in the draft');
  const cPushCmdCountBeforeRetry = m5Cmds.filter((c) => c.kind === 'startAction').length;
  const retryPushCommands = () => m5Cmds.filter((c) => c.kind === 'runRecovery' && c.action.kind === 'retryPush').length;
  await click('Collapse Message');
  await click('View Push Failure');
  assert(
    !!document.querySelector('.message-expanded') && retryPushCommands() === 0
      && m5Cmds.filter((c) => c.kind === 'startAction').length === cPushCmdCountBeforeRetry,
    'Viewing push failure should only open the message sheet, not retry or restart C-Push',
  );
  await click('Retry Push');
  assert(
    retryPushCommands() === 1
      && m5Cmds.filter((c) => c.kind === 'startAction').length === cPushCmdCountBeforeRetry
      && text().includes('1 commit pushed to mirror/feat/pay')
      && text().includes('↑ 0')
      && instructions() === 'keep staged hunk atomic'
      && !document.querySelector('.prompt-textarea'),
    'Retrying push duplicated C-Push, failed to clear ahead count, or failed to clear/collapse extra instructions after push succeeded',
  );

  pullCreatesConflict = true;
  await click('Collapse Message');
  await click('Sync Status');
  await click('Pull & Rebase');
  assert(text().includes('Merge conflict while syncing remote changes') && !!document.querySelector('.message-expanded'), 'Conflict during Pull & Rebase did not expand conflict card');
  await click('Merge Manually');
  assert(text().includes('Waiting for manual merge in IDE') && button('View Merge Status'), 'Switching to manual merge did not enter waitingManual');
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  assert(reconcileCalls >= 1 && !document.querySelector('.message-expanded') && text().includes('Detected merge and push completed in terminal'), 'Window focus did not reconcile or auto-collapse completed terminal merge');
  checks.push('M5 Pull & Rebase, C-Push pushFailed prompt preservation + retry-push-only, manual merge handoff, and focus reconciliation');
}
