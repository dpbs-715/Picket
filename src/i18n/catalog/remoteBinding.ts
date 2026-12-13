export interface RemoteBindingMessages {
  remoteBinding: {
    open: string;
    title: string;
    address: string;
    addressExample: string;
    addressHelp: string;
    pushBranch: (branch: string) => string;
    bind: string;
    bindAndPush: string;
    confirmAndPush: string;
    existingRemoteHelp: string;
    connected: string;
    savedRefresh: string;
    refreshStatus: string;
    refreshShort: string;
    statusNotRefreshed: string;
    remoteNoLongerConfigured: string;
    failed: string;
  };
}

export const remoteBindingEn: RemoteBindingMessages = {
  remoteBinding: {
    open: 'Connect Remote…',
    title: 'Connect Remote',
    address: 'Remote repository address',
    addressExample: 'https://… or git@…',
    addressHelp: 'Copy the HTTPS or SSH clone address from the remote repository page. Connecting only saves the address; it does not push.',
    pushBranch: (branch) => `Branch to push: ${branch}`,
    bind: 'Connect',
    bindAndPush: 'Connect & Push',
    confirmAndPush: 'Confirm & Push',
    existingRemoteHelp: 'Paste the address of the configured remote to confirm where the saved commits will go. Picket will not replace the remote.',
    connected: 'Remote connected. Nothing was pushed.',
    savedRefresh: 'Remote address saved. Nothing was pushed. Refresh to see the updated status.',
    refreshStatus: 'Refresh Remote Status',
    refreshShort: 'Refresh',
    statusNotRefreshed: 'Could not refresh the remote status. Try refreshing again.',
    remoteNoLongerConfigured: 'Git no longer has a remote configured. Confirm an address to connect again.',
    failed: 'Could not connect the remote. Try again.',
  },
};

export const remoteBindingZh: RemoteBindingMessages = {
  remoteBinding: {
    open: '绑定远程…',
    title: '绑定远程仓库',
    address: '远程仓库地址',
    addressExample: 'https://… 或 git@…',
    addressHelp: '在远程仓库页面复制 HTTPS 或 SSH 克隆地址。绑定只保存地址，不会推送。',
    pushBranch: (branch) => `推送分支：${branch}`,
    bind: '绑定',
    bindAndPush: '绑定并推送',
    confirmAndPush: '确认并推送',
    existingRemoteHelp: '粘贴已有远程的地址，确认将本地提交推送到哪里。Picket 不会覆盖远程配置。',
    connected: '远程仓库已绑定，未推送任何提交。',
    savedRefresh: '远程地址已保存，未推送任何提交。请刷新以查看最新状态。',
    refreshStatus: '刷新远程状态',
    refreshShort: '刷新',
    statusNotRefreshed: '无法读取最新的远程状态，请重新刷新。',
    remoteNoLongerConfigured: 'Git 已没有远程配置。请确认地址后重新绑定。',
    failed: '无法绑定远程仓库，请重试。',
  },
};
