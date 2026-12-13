import type { Change } from '../../../shared/generated';
import type { GitOpenFileAction } from '../../../shared/ide-protocol';

function gitStatusLabels(labels: Record<Change['status'], string>) {
  const names = new Map(Object.entries(labels));
  return (status: string) => names.get(status) ?? status;
}
import type { MessageChecklistStatus } from '../../../shared/message-user-protocol';
import type { WorkflowTimelineItem } from '../../../shared/workflow-message-protocol';

export interface WorkbenchMessages {
  header: {
    opening: string;
    openRepository: string;
    createLocalRepository: string;
    creatingRepository: string;
    repositoriesTitle: string;
    repositoryHasChanges: string;
    noRepositoriesOpened: string;
    openLocalRepository: string;
    sessionHistory: string;
    byWorktree: string;
    noSessionHistory: string;
    idle: string;
    noActiveSession: string;
    collapseWindow: string;
    pinWindow: string;
    unpinWindow: string;
    settings: string;
    noBranchSelected: string;
    branchesTitle: string;
    localBranches: string;
    remoteBranches: string;
    worktrees: string;
    jumpToWorktree(label: string): string;
    noLocalBranches: string;
    switchAction: string;
    checkoutAction: string;
    noRemoteBranches: string;
    worktreeUnavailable: string;
    worktreeChangesCount(count: number): string;
    worktreeClean: string;
    remoteDetails: string;
    noRemoteTargetShort: string;
    noRemoteTarget: string;
    remoteUnknownShort: string;
    remoteUnknown: string;
    trackedRemoteBranch: string;
    basedOnLocalRecords(summary: string): string;
    commitsToPush(count: number): string;
    commitsToPull(count: number): string;
    noCommitDifferences: string;
    syncing: string;
    pullAndRebase: string;
  };
  repositoryMenu: {
    actions(name: string): string;
    openInFinder: string;
    openInFinderFailed: string;
    copyPath: string;
    copiedPath: string;
    copyPathFailed: string;
    remove: string;
    removing: string;
    removed(name: string): string;
    removedReceipt: string;
    removeRejected(name: string, message: string): string;
    removeFailed: string;
  };
  changes: {
    panelLabel: string;
    selectAll: string;
    deselectAll: string;
    statusUnavailable: string;
    noneSelected: string;
    selectedSummary(selected: number, total: number, hasPartial: boolean, conflicts: number): string;
    switchToTreeView: string;
    switchToListView: string;
    refreshChanges: string;
    selectFile(path: string): string;
    gitStatus(status: string): string;
    ideActions: {
      merge: string;
      stagedDiff: string;
      open: string;
      diff: string;
    };
    conflictBadge: string;
    partialStagedBadge: string;
    emptyRepoTitle: string;
    browserPreviewHint: string;
    openingRepo: string;
    openLocalRepository: string;
    worktreeUnavailableTitle: string;
    worktreeReadHelp: string;
    worktreeReadDetails: string;
    retryRead: string;
    readingStatus: string;
    gitNotInitializedTitle: string;
    gitNotInitializedHelp: string;
    chooseFolder: string;
    workingTreeClean: string;
    rootDirectory: string;
    selectDirectory(directory: string): string;
    deselectDirectory(directory: string): string;
    collapseDirectory(directory: string): string;
    expandDirectory(directory: string): string;
    localKeepTitle: string;
    localKeepBadge: string;
    localKeepConflicts(count: number): string;
    localKeepEmptyHint: string;
    resizeLocalKeepLabel: string;
    resizeLocalKeepTitle: string;
    noNormalChanges: string;
    submoduleChangesTitle: string;
    submoduleChangesHint: string;
    submoduleBadge: string;
    keepLocallyAction: string;
    moveBackToChangesAction: string;
    dropToLocalKeepHint: string;
    dropToChangesHint: string;
    localKeepSelectedNotice(count: number): string;
    uncheckLocalKeepAction: string;
    fileActionsMenuLabel(path: string): string;
    batchFileActionsMenuLabel(count: number): string;
  };
  dock: {
    expandMessage(title: string): string;
    activeRegionLabel: string;
    collapseMessage: string;
    resizeDockLabel: string;
    resizeDockTitle: string;
    taskProgressLabel: string;
    timelineLabel: string;
    timelineStates: Record<WorkflowTimelineItem['state'], string>;
    checklistStates: Record<MessageChecklistStatus, string>;
    qaLogLabel: string;
    qaEntry(question: string, answer: string): string;
    detailsToggle: string;
    openLinkFailed: string;
    openConflictInEditor(editorShort: string): string;
    openInEditor(editorShort: string): string;
    dismissDone: string;
    recommendedBadge: string;
    multiSelectHint: string;
    showPreview: string;
    hidePreview: string;
    submitAnswers: string;
    cancelQuestion: string;
    dontAskAgainDefault: string;
    customOptionPlaceholder: string;
    replyLabel: string;
    conflictReplyPlaceholder: string;
    questionReplyPlaceholder: string;
    followUpActionPlaceholder: string;
    sendReply: string;
    cancelAction: string;
    copyCode: string;
    copiedCode: string;
    copyCodeFailed: string;
    expandCode: string;
    collapseCode: string;
    defaultCodeTitle: string;
    codeLines(count: number): string;
    skippedFilesToggle(count: number): string;
    emptyFindingsDefault: string;
    severityLabels: {
      high: string;
      medium: string;
      low: string;
      info: string;
    };
  };
  footer: {
    addModel: string;
    selectModelTitle: string;
    manageModelsMenuItem: string;
    switchActionTitle: string;
    switchActionAriaLabel: string;
    defaultCPushSubtitle: string;
    newActionMenuItem: string;
    createWithPiMenuItem: string;
    manageActionsMenuItem: string;
  };
  compact: {
    expandWindow: string;
    barLabel: string;
    switchProject: string;
    projectDrawerLabel: string;
    filesDrawerLabel: string;
    actionsDrawerLabel: string;
    selectedTrigger(selected: number, total: number): string;
    openRepository: string;
    cloneRepository: string;
    newRepository: string;
    status: {
      noRepo: string;
      gitNotInitialized: string;
      readError: string;
      detachedHead: string;
      noneSelected(total: number): string;
      selectedNoModel(selected: number, total: number): string;
      selectedReady(selected: number, total: number): string;
      committingStep(completed: number, total: number): string;
      running: string;
      needsDecision: string;
      waitingManual: string;
      pushFailed: string;
      conflict: string;
    };
    notifications: {
      needsDecisionTitle: string;
      pushFailedTitle: string;
      conflictTitle: string;
      fallbackBody(branch: string): string;
    };
  };
  workbench: {
    ariaLabel: string;
    lowerWorkspaceLabel: string;
    loadStateFailedFallback: string;
    saveStateFailedFallback: string;
    readPinFailedFallback: string;
    setPinFailedFallback: string;
    openModelSettingsAction: string;
    pullRebaseTrackedDone(branch: string): string;
    pullRebaseDone: string;
    pullRebaseFailed: string;
    showNoticeDetails: string;
    hideNoticeDetails: string;
    infoReceipt: string;
    warningReceipt: string;
    errorReceipt: string;
    errorReceiptShort: string;
    branchSwitchReceipt: string;
    branchCheckoutReceipt: string;
    openFileMismatchError: string;
    openedInEditor(shortName: string, action: GitOpenFileAction, fileName: string, line?: number): string;
    branchMismatchError: string;
    branchSwitchIncomplete: string;
    remoteBranchCheckedOut(landedBranch: string, remoteBranch: string): string;
    branchSwitched(landedBranch: string): string;
    readMismatchError: string;
    genericOperationFailed: string;
    detachedPrimaryBlocked: string;
    missingWorktreeError: string;
    cPushInitialTitle: string;
    cPushInitialDescription: string;
    cPushInitialScope(count: number): string;
    actionPreparing: string;
    cPushTimelineFrozen(count: number): string;
    cPushTimelinePlanning: string;
  };
}

export const workbenchEn: WorkbenchMessages = {
  header: {
    opening: 'Opening…',
    openRepository: 'Open Repository',
    createLocalRepository: 'New Local Repository…',
    creatingRepository: 'Creating…',
    repositoriesTitle: 'Repositories',
    repositoryHasChanges: 'Uncommitted changes (excluding Local Keep)',
    noRepositoriesOpened: 'No repository opened yet',
    openLocalRepository: 'Open Local Repository…',
    sessionHistory: 'C-Push Session History',
    byWorktree: 'By worktree',
    noSessionHistory: 'No session history',
    idle: 'Idle',
    noActiveSession: 'No active session',
    collapseWindow: 'Collapse to Compact Mode',
    pinWindow: 'Pin Window',
    unpinWindow: 'Unpin Window',
    settings: 'Settings',
    noBranchSelected: 'No branch',
    branchesTitle: 'Branches',
    localBranches: 'Local Branches',
    remoteBranches: 'Remote Branches',
    worktrees: 'Worktrees',
    jumpToWorktree: (label) => `Jump to ${label}`,
    noLocalBranches: 'No local branches',
    switchAction: 'Switch',
    checkoutAction: 'Checkout',
    noRemoteBranches: 'No remote tracking branches',
    worktreeUnavailable: 'Unavailable',
    worktreeChangesCount: (count) => `${count} changed`,
    worktreeClean: 'Clean',
    remoteDetails: 'Sync Status',
    noRemoteTargetShort: 'No target',
    noRemoteTarget: 'No remote branch set for sync',
    remoteUnknownShort: 'Unknown',
    remoteUnknown: 'Cannot confirm sync status',
    trackedRemoteBranch: 'Remote Branch',
    basedOnLocalRecords: (summary) => `${summary} · Based on local records`,
    commitsToPush: (count) => `${count} commit${count === 1 ? '' : 's'} to push`,
    commitsToPull: (count) => `${count} remote commit${count === 1 ? '' : 's'} to pull`,
    noCommitDifferences: 'No known commit differences',
    syncing: 'Syncing…',
    pullAndRebase: 'Pull & Rebase',
  },
  repositoryMenu: {
    actions: (name) => `More actions for ${name}`,
    openInFinder: 'Open in Finder',
    openInFinderFailed: 'Could not open the directory in Finder.',
    copyPath: 'Copy Path',
    copiedPath: 'Worktree path copied.',
    copyPathFailed: 'Could not copy the worktree path.',
    remove: 'Remove from Picket',
    removing: 'Removing…',
    removed: (name) => `Removed “${name}” from Picket.`,
    removedReceipt: 'Removed',
    removeRejected: (name, message) => `${name}: ${message}`,
    removeFailed: 'Could not remove the repository.',
  },
  changes: {
    panelLabel: 'Changed Files',
    selectAll: 'Select all changes',
    deselectAll: 'Deselect all changes',
    statusUnavailable: 'Status unavailable',
    noneSelected: 'No changes selected',
    selectedSummary: (selected, total, hasPartial, conflicts) => {
      const base = `${selected}/${total} selected${hasPartial ? ' · partial staged' : ''}`;
      return conflicts ? `${base} · ${conflicts} conflict${conflicts === 1 ? '' : 's'}` : base;
    },
    switchToTreeView: 'Switch to directory tree view',
    switchToListView: 'Switch to list view',
    refreshChanges: 'Refresh Changes',
    selectFile: (path) => `Select ${path}`,
    gitStatus: gitStatusLabels({
      M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', U: 'Conflict', T: 'Type changed', C: 'Copied',
    }),
    ideActions: {
      merge: 'Merge',
      stagedDiff: 'Staged Diff',
      open: 'Open',
      diff: 'Diff',
    },
    conflictBadge: '· Conflict',
    partialStagedBadge: '· Partial staged',
    emptyRepoTitle: 'Open Your Git Repository',
    browserPreviewHint: 'Browser preview cannot read local directories',
    openingRepo: 'Opening…',
    openLocalRepository: 'Open Local Repository…',
    worktreeUnavailableTitle: 'Unable to read Git status',
    worktreeReadHelp: 'Check that you can access the folder, then try again.',
    worktreeReadDetails: 'Technical Details',
    retryRead: 'Retry Read',
    readingStatus: 'Reading…',
    gitNotInitializedTitle: 'Git is not initialized here',
    gitNotInitializedHelp: 'Select this folder again to initialize Git.',
    chooseFolder: 'Choose Folder…',
    workingTreeClean: 'No uncommitted changes',
    rootDirectory: '(root)',
    selectDirectory: (directory) => `Select directory ${directory}`,
    deselectDirectory: (directory) => `Deselect directory ${directory}`,
    collapseDirectory: (directory) => `Collapse directory ${directory}`,
    expandDirectory: (directory) => `Expand directory ${directory}`,
    localKeepTitle: 'Local Keep',
    localKeepBadge: '· Local keep',
    localKeepConflicts: (count) => `${count} conflict${count === 1 ? '' : 's'}`,
    localKeepEmptyHint: 'Drag files here or right-click a file to keep locally without committing',
    resizeLocalKeepLabel: 'Resize Local Keep height',
    resizeLocalKeepTitle: 'Drag to resize Local Keep height (double-click to reset)',
    noNormalChanges: 'No changes outside Local Keep',
    submoduleChangesTitle: 'Submodule changes',
    submoduleChangesHint: 'These changes cannot be selected in the parent repository. Commit file changes inside the submodule separately.',
    submoduleBadge: 'Submodule',
    keepLocallyAction: 'Keep Locally (Do Not Commit)',
    moveBackToChangesAction: 'Move Back to Changes',
    dropToLocalKeepHint: 'Drop to keep locally',
    dropToChangesHint: 'Drop to move back to changes',
    localKeepSelectedNotice: (count) =>
      `${count} Local Keep file${count === 1 ? ' is' : 's are'} checked and will be included`,
    uncheckLocalKeepAction: 'Uncheck',
    fileActionsMenuLabel: (path) => `Actions for ${path}`,
    batchFileActionsMenuLabel: (count) => `Actions for ${count} selected files`,
  },
  dock: {
    expandMessage: (title) => `Expand message: ${title}`,
    activeRegionLabel: 'Active Session',
    collapseMessage: 'Collapse Message',
    resizeDockLabel: 'Resize message panel height',
    resizeDockTitle: 'Drag to resize message panel (double-click to toggle full height / reset)',
    taskProgressLabel: 'Task progress',
    timelineLabel: 'Session execution steps',
    timelineStates: { done: 'Completed', active: 'In progress', failed: 'Failed' },
    checklistStates: { pass: 'Passed', fail: 'Failed', warn: 'Warning', skip: 'Skipped', running: 'Running' },
    qaLogLabel: 'Session Q&A log',
    qaEntry: (question, answer) => `Q&A: ${question} → ${answer}`,
    detailsToggle: 'Execution details',
    openLinkFailed: 'Could not open the link in your default browser.',
    openConflictInEditor: (editorShort) => `Open conflicted file in ${editorShort}`,
    openInEditor: (editorShort) => `Open in ${editorShort}`,
    dismissDone: 'Dismiss completed notice',
    recommendedBadge: 'Recommended',
    multiSelectHint: 'Select one or more',
    showPreview: 'Preview',
    hidePreview: 'Hide',
    submitAnswers: 'Submit',
    cancelQuestion: 'Cancel',
    dontAskAgainDefault: 'Do not ask again for this action',
    customOptionPlaceholder: 'Or type another instruction and press Enter…',
    replyLabel: 'Reply to active message',
    conflictReplyPlaceholder: 'Enter merge instructions and press Enter…',
    questionReplyPlaceholder: 'Or enter custom instructions and press Enter…',
    followUpActionPlaceholder: 'Continue or adjust this action and press Enter…',
    sendReply: 'Send Reply',
    cancelAction: 'Cancel',
    copyCode: 'Copy',
    copiedCode: 'Copied',
    copyCodeFailed: 'Could not copy the code.',
    expandCode: 'Expand',
    collapseCode: 'Collapse',
    defaultCodeTitle: 'Output',
    codeLines: (count) => `${count} line${count === 1 ? '' : 's'}`,
    skippedFilesToggle: (count) => `${count} file${count === 1 ? '' : 's'} skipped`,
    emptyFindingsDefault: 'No issues found',
    severityLabels: {
      high: 'High',
      medium: 'Medium',
      low: 'Suggestion',
      info: 'Info',
    },
  },
  footer: {
    addModel: 'Add Model',
    selectModelTitle: 'Select Model',
    manageModelsMenuItem: 'Manage Models…',
    switchActionTitle: 'Switch Action',
    switchActionAriaLabel: 'Switch primary action',
    defaultCPushSubtitle: 'Default smart split commit & push',
    newActionMenuItem: 'New Action…',
    createWithPiMenuItem: 'Create with Picket…',
    manageActionsMenuItem: 'Manage Actions…',
  },
  compact: {
    expandWindow: 'Expand Workbench',
    barLabel: 'Compact Workbench',
    switchProject: 'Switch project',
    projectDrawerLabel: 'Opened repositories',
    filesDrawerLabel: 'Changed files',
    actionsDrawerLabel: 'Switch primary action',
    selectedTrigger: (selected, total) => `Selected ${selected}/${total}`,
    openRepository: 'Open',
    cloneRepository: 'Clone',
    newRepository: 'New',
    status: {
      noRepo: 'Open a repository ▸',
      gitNotInitialized: 'Git not initialized ▸',
      readError: 'Git read failed ▸',
      detachedHead: 'Detached HEAD ▸',
      noneSelected: (total) => `0/${total} selected ▸`,
      selectedNoModel: (selected, total) => `Selected ${selected}/${total} · No model`,
      selectedReady: (selected, total) => `Selected ${selected}/${total} · Ready`,
      committingStep: (completed, total) => `Committing ${completed}/${total}…`,
      running: 'Running C-Push…',
      needsDecision: 'Needs decision ▸',
      waitingManual: 'Manual merge ▸',
      pushFailed: 'Push failed ▸',
      conflict: 'Conflict ▸',
    },
    notifications: {
      needsDecisionTitle: 'Picket · Decision Needed',
      pushFailedTitle: 'Picket · Push Failed',
      conflictTitle: 'Picket · Merge Conflict',
      fallbackBody: (branch) => `${branch} needs your attention in Picket.`,
    },
  },
  workbench: {
    ariaLabel: 'Picket Workbench',
    lowerWorkspaceLabel: 'Prompt and messages',
    loadStateFailedFallback: 'Unable to load saved local workbench state.',
    saveStateFailedFallback: 'Unable to save local prompt state; current window input is preserved.',
    readPinFailedFallback: 'Unable to read window pin state. Try pinning the window again.',
    setPinFailedFallback: 'Unable to change window pin state.',
    openModelSettingsAction: 'Model Settings',
    pullRebaseTrackedDone: (branch) => `Pull & rebase complete · ${branch}`,
    pullRebaseDone: 'Pull & rebase complete',
    pullRebaseFailed: 'Pull & rebase failed',
    showNoticeDetails: 'View details',
    hideNoticeDetails: 'Hide details',
    infoReceipt: 'Notice',
    warningReceipt: 'Warning',
    errorReceipt: 'Operation failed',
    errorReceiptShort: 'Failed',
    branchSwitchReceipt: 'Switched',
    branchCheckoutReceipt: 'Checked out',
    openFileMismatchError: 'Desktop did not return a matching editor launch result.',
    openedInEditor: (shortName, action, fileName, line) => {
      if (action === 'goto') return `Jumped to ${fileName}:${line} in ${shortName}`;
      if (action === 'merge') return `Opened conflict merge in ${shortName}: ${fileName}`;
      if (action === 'stagedDiff') return `Opened staged diff in ${shortName}: ${fileName}`;
      if (action === 'open') return `Opened file in ${shortName}: ${fileName}`;
      return `Opened diff in ${shortName}: ${fileName}`;
    },
    branchMismatchError: 'Git did not return a matching branch result. Refresh to verify status.',
    branchSwitchIncomplete: 'Branch switch did not complete',
    remoteBranchCheckedOut: (landedBranch, remoteBranch) =>
      `Checked out ${landedBranch} (tracking ${remoteBranch}).`,
    branchSwitched: (landedBranch) => `Switched to ${landedBranch}.`,
    readMismatchError: 'Git did not return a matching read result; prompt and selection preserved.',
    genericOperationFailed: 'Operation did not complete; prompt and selection preserved.',
    detachedPrimaryBlocked: 'HEAD is detached. Switch to a local branch in the header or in your IDE/terminal first; prompt and selection preserved.',
    missingWorktreeError: 'This worktree is no longer in Git’s active worktree list; prompt and selection preserved. Reopen the directory.',
    cPushInitialTitle: 'Analyzing and splitting selected changes…',
    cPushInitialDescription: 'Authorized scope frozen; unselected files and unstaged drafts stay untouched.',
    cPushInitialScope: (count) => `${count} selected file${count === 1 ? '' : 's'}`,
    actionPreparing: 'Preparing action…',
    cPushTimelineFrozen: (count) => `Froze scope for ${count} selected file${count === 1 ? '' : 's'}`,
    cPushTimelinePlanning: 'Analyzing change ownership and planning split commits…',
  },
};

export const workbenchZh: WorkbenchMessages = {
  header: {
    opening: '正在打开…',
    openRepository: '打开仓库',
    createLocalRepository: '新建本地仓库…',
    creatingRepository: '正在新建…',
    repositoriesTitle: '仓库',
    repositoryHasChanges: '有未提交的变更（不含本地保留）',
    noRepositoriesOpened: '尚未打开仓库',
    openLocalRepository: '打开本机仓库…',
    sessionHistory: 'C-Push 会话记录',
    byWorktree: '按工作树',
    noSessionHistory: '暂无会话记录',
    idle: '空闲',
    noActiveSession: '暂无进行中的会话',
    collapseWindow: '收起为紧凑模式',
    pinWindow: '窗口置顶',
    unpinWindow: '取消置顶',
    settings: '设置',
    noBranchSelected: '未选择分支',
    branchesTitle: '分支',
    localBranches: '本地分支',
    remoteBranches: '远程分支',
    worktrees: '工作树',
    jumpToWorktree: (label) => `跳转 ${label}`,
    noLocalBranches: '尚无本地分支',
    switchAction: '切换',
    checkoutAction: '检出',
    noRemoteBranches: '暂无远程跟踪分支',
    worktreeUnavailable: '不可用',
    worktreeChangesCount: (count) => `${count} 项`,
    worktreeClean: '干净',
    remoteDetails: '同步状态',
    noRemoteTargetShort: '未设目标',
    noRemoteTarget: '未设置要同步的远程分支',
    remoteUnknownShort: '状态未知',
    remoteUnknown: '无法确认同步状态',
    trackedRemoteBranch: '远程分支',
    basedOnLocalRecords: (summary) => `${summary} · 按本机记录`,
    commitsToPush: (count) => `${count} 个提交待推送`,
    commitsToPull: (count) => `远程有 ${count} 个提交待拉取`,
    noCommitDifferences: '未发现提交差异',
    syncing: '同步中…',
    pullAndRebase: '拉取并变基',
  },
  repositoryMenu: {
    actions: (name) => `${name} 的更多操作`,
    openInFinder: '在 Finder 中打开',
    openInFinderFailed: '无法在 Finder 中打开该目录。',
    copyPath: '复制路径',
    copiedPath: '已复制工作树路径。',
    copyPathFailed: '无法复制工作树路径。',
    remove: '从 Picket 移除',
    removing: '正在移除…',
    removed: (name) => `已从 Picket 移除「${name}」。`,
    removedReceipt: '已移除',
    removeRejected: (name, message) => `${name}：${message}`,
    removeFailed: '无法移除仓库。',
  },
  changes: {
    panelLabel: '变更文件',
    selectAll: '全选变更',
    deselectAll: '取消全选变更',
    statusUnavailable: '状态不可用',
    noneSelected: '未选择变更',
    selectedSummary: (selected, total, hasPartial, conflicts) => {
      const base = `已选 ${selected}/${total} 项${hasPartial ? ' · 含部分暂存' : ''}`;
      return conflicts ? `${base} · ${conflicts} 个冲突` : base;
    },
    switchToTreeView: '切换目录树视图',
    switchToListView: '切换列表视图',
    refreshChanges: '刷新变更',
    selectFile: (path) => `选择 ${path}`,
    gitStatus: gitStatusLabels({
      M: '已修改', A: '已添加', D: '已删除', R: '已重命名', U: '冲突', T: '类型已更改', C: '已复制',
    }),
    ideActions: {
      merge: '合并',
      stagedDiff: '已暂存 Diff',
      open: '打开',
      diff: 'Diff',
    },
    conflictBadge: '· 冲突',
    partialStagedBadge: '· 部分暂存',
    emptyRepoTitle: '打开你的 Git 仓库',
    browserPreviewHint: '浏览器预览不读取本机目录',
    openingRepo: '正在打开…',
    openLocalRepository: '打开本机仓库…',
    worktreeUnavailableTitle: '无法读取 Git 状态',
    worktreeReadHelp: '请确认文件夹可以访问，再重试。',
    worktreeReadDetails: '技术详情',
    retryRead: '重试读取',
    readingStatus: '正在读取…',
    gitNotInitializedTitle: '此文件夹尚未初始化 Git',
    gitNotInitializedHelp: '重新选择此文件夹，再确认初始化。',
    chooseFolder: '选择文件夹…',
    workingTreeClean: '没有未提交的改动',
    rootDirectory: '(根目录)',
    selectDirectory: (directory) => `选择目录 ${directory}`,
    deselectDirectory: (directory) => `取消选择目录 ${directory}`,
    collapseDirectory: (directory) => `折叠目录 ${directory}`,
    expandDirectory: (directory) => `展开目录 ${directory}`,
    localKeepTitle: '本地保留',
    localKeepBadge: '· 本地保留',
    localKeepConflicts: (count) => `${count} 个冲突`,
    localKeepEmptyHint: '将文件拖入此处，或在文件上右键选择“本地保留（不提交）”',
    resizeLocalKeepLabel: '调整本地保留区域高度',
    resizeLocalKeepTitle: '上下拖拽调整本地保留高度（双击恢复默认）',
    noNormalChanges: '除本地保留外暂无其他变更',
    submoduleChangesTitle: '子模块相关变更',
    submoduleChangesHint: '这些变更不能在父仓库勾选。子模块里的文件改动需要在子模块内单独提交。',
    submoduleBadge: '子模块',
    keepLocallyAction: '本地保留（不提交）',
    moveBackToChangesAction: '移回变更列表',
    dropToLocalKeepHint: '松开移入本地保留',
    dropToChangesHint: '松开移回变更列表',
    localKeepSelectedNotice: (count) => `已勾选 ${count} 个本地保留文件，本次操作将一并包含`,
    uncheckLocalKeepAction: '取消勾选',
    fileActionsMenuLabel: (path) => `${path} 操作菜单`,
    batchFileActionsMenuLabel: (count) => `已选 ${count} 个文件的操作菜单`,
  },
  dock: {
    expandMessage: (title) => `展开消息：${title}`,
    activeRegionLabel: '当前事项',
    collapseMessage: '收起消息',
    resizeDockLabel: '调整消息面板高度',
    resizeDockTitle: '上下拖拽调整高度（双击撑满或恢复默认）',
    taskProgressLabel: '任务进度',
    timelineLabel: '会话执行步骤',
    timelineStates: { done: '已完成', active: '进行中', failed: '失败' },
    checklistStates: { pass: '通过', fail: '失败', warn: '警告', skip: '已跳过', running: '运行中' },
    qaLogLabel: '会话问答记录',
    qaEntry: (question, answer) => `问答：${question} → ${answer}`,
    detailsToggle: '执行过程',
    openLinkFailed: '无法在默认浏览器中打开此链接。',
    openConflictInEditor: (editorShort) => `在 ${editorShort} 中打开冲突文件`,
    openInEditor: (editorShort) => `在 ${editorShort} 打开`,
    dismissDone: '关闭已完成提示',
    recommendedBadge: '推荐',
    multiSelectHint: '可多选',
    showPreview: '预览',
    hidePreview: '收起',
    submitAnswers: '提交选择',
    cancelQuestion: '取消',
    dontAskAgainDefault: '此按钮不再提示',
    customOptionPlaceholder: '或输入其他要求并回车…',
    replyLabel: '回复当前事项',
    conflictReplyPlaceholder: '输入合并要求，回车发送…',
    questionReplyPlaceholder: '或输入更具体的要求，回车发送…',
    followUpActionPlaceholder: '继续追问或补充下一步指令，回车发送…',
    sendReply: '发送回复',
    cancelAction: '取消执行',
    copyCode: '复制',
    copiedCode: '已复制',
    copyCodeFailed: '无法复制代码。',
    expandCode: '展开',
    collapseCode: '收起',
    defaultCodeTitle: '输出',
    codeLines: (count) => `${count} 行`,
    skippedFilesToggle: (count) => `已跳过 ${count} 个未审查文件`,
    emptyFindingsDefault: '未发现风险项',
    severityLabels: {
      high: '高危',
      medium: '中危',
      low: '建议',
      info: '提示',
    },
  },
  footer: {
    addModel: '添加模型',
    selectModelTitle: '选择模型',
    manageModelsMenuItem: '管理模型…',
    switchActionTitle: '切换主动作',
    switchActionAriaLabel: '切换主按钮动作',
    defaultCPushSubtitle: '默认智能拆分提交并推送',
    newActionMenuItem: '新建自定义按钮…',
    createWithPiMenuItem: '跟 Picket 对话创建…',
    manageActionsMenuItem: '管理按钮…',
  },
  compact: {
    expandWindow: '展开完整工作台',
    barLabel: '紧凑工作台',
    switchProject: '切换项目',
    projectDrawerLabel: '已打开仓库',
    filesDrawerLabel: '变更文件',
    actionsDrawerLabel: '切换主按钮动作',
    selectedTrigger: (selected, total) => `已选 ${selected}/${total}`,
    openRepository: '打开',
    cloneRepository: '克隆',
    newRepository: '新建',
    status: {
      noRepo: '打开仓库 ▸',
      gitNotInitialized: '未初始化 Git ▸',
      readError: 'Git 读取失败 ▸',
      detachedHead: '分离 HEAD ▸',
      noneSelected: (total) => `已选 0/${total} ▸`,
      selectedNoModel: (selected, total) => `已选 ${selected}/${total} · 未配置模型`,
      selectedReady: (selected, total) => `已选 ${selected}/${total} · 就绪`,
      committingStep: (completed, total) => `正在提交 ${completed}/${total}…`,
      running: '正在执行 C-Push…',
      needsDecision: '待你决定 ▸',
      waitingManual: '等待手动合并 ▸',
      pushFailed: '推送失败 ▸',
      conflict: '有冲突 ▸',
    },
    notifications: {
      needsDecisionTitle: 'Picket · 待你决定',
      pushFailedTitle: 'Picket · 推送失败',
      conflictTitle: 'Picket · 代码冲突',
      fallbackBody: (branch) => `${branch} 在 Picket 中需要你处理。`,
    },
  },
  workbench: {
    ariaLabel: 'Picket 工作台',
    lowerWorkspaceLabel: '提示词与消息',
    loadStateFailedFallback: '无法读取本地工作台保存记录。',
    saveStateFailedFallback: '无法保存本地提示词状态；当前窗口输入仍已保留。',
    readPinFailedFallback: '无法读取窗口置顶状态，请重试窗口置顶操作。',
    setPinFailedFallback: '无法设置窗口置顶',
    openModelSettingsAction: '模型设置',
    pullRebaseTrackedDone: (branch) => `已拉取并变基 · ${branch}`,
    pullRebaseDone: '已完成拉取并变基',
    pullRebaseFailed: '拉取并变基失败',
    showNoticeDetails: '查看详情',
    hideNoticeDetails: '收起详情',
    infoReceipt: '提示',
    warningReceipt: '警告',
    errorReceipt: '操作失败',
    errorReceiptShort: '失败',
    branchSwitchReceipt: '已切换',
    branchCheckoutReceipt: '已检出',
    openFileMismatchError: '桌面层未返回匹配的编辑器联动结果。',
    openedInEditor: (shortName, action, fileName, line) => {
      const detail = action === 'goto' ? `定位到 ${fileName}:${line}`
        : action === 'merge' ? `打开冲突合并：${fileName}`
        : action === 'stagedDiff' ? `打开已暂存 Diff：${fileName}`
        : action === 'open' ? `打开文件：${fileName}`
        : `打开 Diff：${fileName}`;
      return `已在 ${shortName} ${detail}`;
    },
    branchMismatchError: 'Git 未返回匹配的分支结果，请刷新核对实际状态。',
    branchSwitchIncomplete: '分支切换未完成',
    remoteBranchCheckedOut: (landedBranch, remoteBranch) =>
      `已检出 ${landedBranch}（跟踪 ${remoteBranch}）。`,
    branchSwitched: (landedBranch) => `已切换到 ${landedBranch}。`,
    readMismatchError: 'Git 未返回匹配的读取结果，当前提示词与选择已保留。',
    genericOperationFailed: '操作未完成，当前提示词与选择已保留。',
    detachedPrimaryBlocked: '当前处于分离 HEAD，请先在顶部切换已有分支，或在 IDE / 终端切好分支。提示词和所选范围已保留。',
    missingWorktreeError: '该工作树已不在 Git 的最新列表中，提示词和选择已保留，请重新打开目录。',
    cPushInitialTitle: '正在分析并拆分已选改动…',
    cPushInitialDescription: '已固定本次授权范围；未选文件与未暂存草稿保留在原处。',
    cPushInitialScope: (count) => `${count} 个已选文件`,
    actionPreparing: '正在准备执行…',
    cPushTimelineFrozen: (count) => `已固定 ${count} 个已选文件范围`,
    cPushTimelinePlanning: '正在分析改动归属并规划拆分提交…',
  },
};
