export interface GitHistoryMessages {
  gitHistory: {
    title: string;
    open: string;
    closeTab: (repository: string) => string;
    branches: string;
    currentBranch: string;
    localBranches: string;
    remoteBranches: string;
    search: string;
    clearSearch: string;
    refresh: string;
    commits: string;
    loadMore: string;
    loading: string;
    noCommits: string;
    noMatches: string;
    noSelection: string;
    noFiles: string;
    noSubject: string;
    loadingDetails: string;
    changedFiles: (count: number) => string;
    commitDetails: string;
    openDiff: (path: string) => string;
    firstParent: (hash: string) => string;
    copyHash: string;
    copied: string;
    copyFailed: string;
    readFailed: string;
    retry: string;
    openFailed: string;
    diffFailed: string;
    replyMismatch: string;
    toolsWindow: string;
  };
}

export const gitHistoryEn: GitHistoryMessages = {
  gitHistory: {
    title: 'Git Log',
    open: 'Open Git Log',
    closeTab: (repository) => `Close Git Log for ${repository}`,
    branches: 'Branches',
    currentBranch: 'Current branch',
    localBranches: 'Local branches',
    remoteBranches: 'Remote branches (local records)',
    search: 'Search commit messages or hashes',
    clearSearch: 'Clear commit search',
    refresh: 'Refresh Git Log',
    commits: 'Commits',
    loadMore: 'Load more commits',
    loading: 'Reading commits…',
    noCommits: 'No commits in this view',
    noMatches: 'No matching commits',
    noSelection: 'Select a commit to see its changes',
    noFiles: 'No changed files',
    noSubject: 'No commit message',
    loadingDetails: 'Reading commit details…',
    changedFiles: (count) => `Changed files · ${count}`,
    commitDetails: 'Commit details',
    openDiff: (path) => `Open historical diff for ${path} in IDE`,
    firstParent: (hash) => `Compared with first parent ${hash}`,
    copyHash: 'Copy full hash',
    copied: 'Copied',
    copyFailed: 'Could not copy the hash. You can select and copy it manually.',
    readFailed: 'Could not read the local commit history.',
    retry: 'Retry',
    openFailed: 'Could not open Git Log.',
    diffFailed: 'Could not open the historical diff in the IDE.',
    replyMismatch: 'The Git history reply did not match this request. Refresh and try again.',
    toolsWindow: 'Tools',
  },
};

export const gitHistoryZh: GitHistoryMessages = {
  gitHistory: {
    title: '提交历史',
    open: '打开提交历史',
    closeTab: (repository) => `关闭 ${repository} 的提交历史`,
    branches: '分支',
    currentBranch: '当前分支',
    localBranches: '本地分支',
    remoteBranches: '远端分支（本机记录）',
    search: '搜索提交说明或哈希',
    clearSearch: '清空提交搜索',
    refresh: '刷新提交历史',
    commits: '提交记录',
    loadMore: '加载更多提交',
    loading: '正在读取提交…',
    noCommits: '当前范围没有提交',
    noMatches: '没有匹配的提交',
    noSelection: '选择一条提交查看改动',
    noFiles: '没有改动文件',
    noSubject: '无提交说明',
    loadingDetails: '正在读取提交详情…',
    changedFiles: (count) => `改动文件 · ${count}`,
    commitDetails: '提交详情',
    openDiff: (path) => `在 IDE 对比 ${path} 的历史版本`,
    firstParent: (hash) => `与第一父提交 ${hash} 对比`,
    copyHash: '复制完整哈希',
    copied: '已复制',
    copyFailed: '无法复制哈希，可以选中文字后手动复制。',
    readFailed: '无法读取本地提交历史。',
    retry: '重试',
    openFailed: '无法打开提交历史。',
    diffFailed: '无法在 IDE 打开这次历史对比。',
    replyMismatch: '提交历史结果与本次请求不匹配，请刷新后重试。',
    toolsWindow: '工具窗口',
  },
};
