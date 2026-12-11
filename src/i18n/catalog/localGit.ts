export interface LocalGitMessages {
  localGit: {
    checkout: string;
    openWorktree: (label: string) => string;
    branchActions: (label: string) => string;
    searchBranches: string;
    clearBranchSearch: string;
    noBranchMatches: string;
    worktreeActions: (label: string) => string;
    newBranch: string;
    newLocalBranch: string;
    newWorktree: string;
    deleteBranch: string;
    removeWorktree: string;
    mergeInto: (target: string) => string;
    merge: string;
    continueMerge: string;
    abortMerge: string;
    mergePaused: string;
    mergeInEditor: string;
    viewMerge: string;
    mergeNoLongerPending: string;
    removalUnavailable: string;
    removalPrimary: string;
    removalDetached: string;
    removalMergeActive: string;
    removalLocked: string;
    mergeResolution: string;
    cannotAbort: string;
    source: string;
    branchName: string;
    folderName: string;
    parentFolder: string;
    chooseParent: string;
    newBranchOption: string;
    newBranchRequired: string;
    createOpenWorktree: string;
    destination: (path: string) => string;
    create: string;
    createAndCheckout: string;
    working: string;
    confirmMerge: string;
    confirmRemoteMerge: string;
    remoteStartLocalCopy: string;
    remoteWorktreeNeedsBranch: string;
    fetchUpdates: string;
    fetchRemoteLabel: string;
    chooseFetchRemote: string;
    fetchRemoteUnavailable: string;
    fetchRemote: (remote: string) => string;
    confirmFetch: (remote: string) => string;
    fetchedRemote: (remote: string) => string;
    confirmContinue: string;
    confirmAbort: string;
    confirmDelete: (name: string, branch: string) => string;
    confirmRemove: (branch: string) => string;
    stale: string;
    failure: string;
    repositoryBusy: string;
    branchCreated: (name: string) => string;
    branchDeleted: (name: string) => string;
    worktreeCreated: string;
    worktreeRemoved: string;
    merged: string;
    alreadyMerged: string;
    mergeAborted: string;
  };
}

export const localGitEn: LocalGitMessages = { localGit: {
  checkout: 'Checkout',
  openWorktree: (label) => `Go to ${label}`,
  branchActions: (label) => `Actions for branch ${label}`,
  searchBranches: 'Search branches and worktrees',
  clearBranchSearch: 'Clear branch search',
  noBranchMatches: 'No matching branches or worktrees.',
  worktreeActions: (label) => `Actions for worktree ${label}`,
  newBranch: 'New Branch…',
  newLocalBranch: 'New Local Branch…',
  newWorktree: 'New Worktree…',
  deleteBranch: 'Delete Local Branch…',
  removeWorktree: 'Remove Worktree…',
  mergeInto: (target) => `Merge into ${target}…`,
  merge: 'Merge',
  continueMerge: 'Continue Merge',
  abortMerge: 'Abort Merge',
  mergePaused: 'Merge in progress',
  mergeInEditor: 'Finish or abort this merge in your IDE or terminal.',
  viewMerge: 'View Merge…',
  mergeNoLongerPending: 'Git no longer shows a merge in progress. Check the branch status for the result.',
  removalUnavailable: 'Git cannot read this worktree. Restore access to the directory and refresh before removing it.',
  removalPrimary: 'The primary checkout cannot be removed as a worktree.',
  removalDetached: 'Check out a local branch first so this worktree’s commits stay reachable.',
  removalMergeActive: 'Finish or abort the merge in this worktree before removing it.',
  removalLocked: 'Git has locked this worktree. Unlock it in your IDE or terminal, then refresh.',
  mergeResolution: 'Resolve and stage the files in your IDE, then refresh.',
  cannotAbort: 'Save your new edits before aborting in your IDE or terminal.',
  source: 'From branch',
  branchName: 'Branch name',
  folderName: 'Folder name',
  parentFolder: 'Location',
  chooseParent: 'Choose a parent folder',
  newBranchOption: 'New branch',
  newBranchRequired: 'This source is already checked out or detached. The new worktree needs its own branch.',
  createOpenWorktree: 'Create & Open Worktree',
  destination: (path) => `Worktree folder: ${path}`,
  create: 'Create',
  createAndCheckout: 'Create & Checkout',
  working: 'Working…',
  confirmMerge: 'Merge committed changes locally. Nothing will be pushed.',
  confirmRemoteMerge: 'Merge the local record of this remote branch. This does not fetch or push.',
  remoteStartLocalCopy: 'Uses the local record of the remote branch. No fetch or upstream change.',
  remoteWorktreeNeedsBranch: 'Create a local branch to check out this remote starting point in a new worktree.',
  fetchUpdates: 'Fetch Updates',
  fetchRemoteLabel: 'Remote',
  chooseFetchRemote: 'Choose a remote',
  fetchRemoteUnavailable: 'No remote is available. Refresh Git status and try again.',
  fetchRemote: (remote) => `Fetch Updates from ${remote}…`,
  confirmFetch: (remote) => `Update local tracking records from ${remote}. This will not switch branches or change files.`,
  fetchedRemote: (remote) => `Fetched updates from ${remote}.`,
  confirmContinue: 'Finish this merge using the staged resolutions. Nothing will be pushed.',
  confirmAbort: 'Abort this merge and return this directory to its pre-merge state.',
  confirmDelete: (name, branch) => `Delete the local branch ${name}? Its commits must be contained in ${branch}. This does not delete a remote branch.`,
  confirmRemove: (branch) => `Delete this local directory? The ${branch} branch will be kept.`,
  stale: 'The checkout changed. Go back and review the operation again.',
  failure: 'Git operation did not complete',
  repositoryBusy: 'Finish the pending Git operation in this repository before continuing.',
  branchCreated: (name) => `Created ${name}.`,
  branchDeleted: (name) => `Deleted local branch ${name}.`,
  worktreeCreated: 'Worktree created.',
  worktreeRemoved: 'Worktree removed. Its branch was kept.',
  merged: 'Merged locally.',
  alreadyMerged: 'The current branch already contains these commits.',
  mergeAborted: 'Merge aborted.',
} };

export const localGitZh: LocalGitMessages = { localGit: {
  checkout: '检出',
  openWorktree: (label) => `前往 ${label}`,
  branchActions: (label) => `${label} 分支操作`,
  searchBranches: '搜索分支和工作树',
  clearBranchSearch: '清空分支搜索',
  noBranchMatches: '没有匹配的分支或工作树。',
  worktreeActions: (label) => `${label} 工作树操作`,
  newBranch: '新建分支…',
  newLocalBranch: '新建本地分支…',
  newWorktree: '新建工作树…',
  deleteBranch: '删除本地分支…',
  removeWorktree: '移除工作树…',
  mergeInto: (target) => `合并到 ${target}…`,
  merge: '合并',
  continueMerge: '继续合并',
  abortMerge: '取消合并',
  mergePaused: '合并进行中',
  mergeInEditor: '请在 IDE 或终端完成或取消这次合并。',
  viewMerge: '查看合并…',
  mergeNoLongerPending: 'Git 已没有正在进行的合并。请查看当前分支状态确认结果。',
  removalUnavailable: 'Git 无法读取这个工作树。请恢复目录访问，再刷新后移除。',
  removalPrimary: '主工作目录不能作为关联工作树移除。',
  removalDetached: '请先检出本地分支，避免移除工作树后找不到它的提交。',
  removalMergeActive: '请先完成或取消这个工作树里的合并，再移除。',
  removalLocked: 'Git 已锁定这个工作树。请在 IDE 或终端解锁，再刷新。',
  mergeResolution: '请在 IDE 中解决并暂存冲突文件，然后刷新。',
  cannotAbort: '请先保存新改动，再在 IDE 或终端取消合并。',
  source: '来源分支',
  branchName: '分支名',
  folderName: '目录名',
  parentFolder: '保存位置',
  chooseParent: '选择父目录',
  newBranchOption: '新建分支',
  newBranchRequired: '来源已在工作树检出或处于分离 HEAD，新工作树需要自己的分支。',
  createOpenWorktree: '新建并打开工作树',
  destination: (path) => `工作树将创建于：${path}`,
  create: '新建',
  createAndCheckout: '新建并检出',
  working: '处理中…',
  confirmMerge: '只合入已提交的改动，不会推送。',
  confirmRemoteMerge: '合入这条远程分支的本机记录，不会联网获取或推送。',
  remoteStartLocalCopy: '使用远程分支在本机的记录，不联网，也不设置跟踪分支。',
  remoteWorktreeNeedsBranch: '需要新建一条本地分支，才能在新工作树里使用这个远程起点。',
  fetchUpdates: '获取更新',
  fetchRemoteLabel: '远程仓库',
  chooseFetchRemote: '选择远程仓库',
  fetchRemoteUnavailable: '没有可用的远程仓库。请刷新 Git 状态后再试。',
  fetchRemote: (remote) => `从 ${remote} 获取更新…`,
  confirmFetch: (remote) => `从 ${remote} 更新本机的远程分支记录，不切换分支，也不改动文件。`,
  fetchedRemote: (remote) => `已从 ${remote} 获取更新。`,
  confirmContinue: '用已暂存的解决结果完成合并，不会推送。',
  confirmAbort: '取消这次合并，将此目录恢复到合并前的状态。',
  confirmDelete: (name, branch) => `删除本地分支 ${name}？它的提交必须已包含在 ${branch}，不会删除远程分支。`,
  confirmRemove: (branch) => `删除这个本地目录？分支 ${branch} 会保留。`,
  stale: 'Git 状态已变化，请返回并重新确认。',
  failure: 'Git 操作未完成',
  repositoryBusy: '请先完成此仓库里未结束的 Git 操作，再继续。',
  branchCreated: (name) => `已新建 ${name}。`,
  branchDeleted: (name) => `已删除本地分支 ${name}。`,
  worktreeCreated: '已新建工作树。',
  worktreeRemoved: '已移除工作树，分支已保留。',
  merged: '已在本地合并。',
  alreadyMerged: '当前分支已包含这些提交。',
  mergeAborted: '已取消合并。',
} };
