import type { ClonePhase } from '../../../shared/generated';

export interface RepositoryCloneMessages {
  repositoryClone: {
    menu: string;
    title: string;
    viewProgress: string;
    viewSaved: string;
    url: string;
    addressExample: string;
    folderName: string;
    location: string;
    choose: string;
    choosing: string;
    chooseLocation: string;
    destination(path: string): string;
    submit: string;
    phases: Record<ClonePhase, string>;
    cancelClone: string;
    cancelling: string;
    cancelled: string;
    pickFailed: string;
    failed: string;
    saved: string;
    close: string;
    openFailed: string;
    retryOpen: string;
    opening: string;
    completed(name: string): string;
    opened(name: string): string;
    receipt: string;
  };
}

export const repositoryCloneEn: RepositoryCloneMessages = { repositoryClone: {
  menu: 'Clone Remote Repository…',
  title: 'Clone Remote Repository',
  viewProgress: 'View Clone Progress…',
  viewSaved: 'Open Cloned Repository…',
  url: 'Repository URL',
  addressExample: 'https://example.com/team/project.git',
  folderName: 'Folder name',
  location: 'Save in',
  choose: 'Choose…',
  choosing: 'Choosing…',
  chooseLocation: 'No folder selected',
  destination: (path) => `Will save to ${path}`,
  submit: 'Clone & Open',
  phases: { connecting: 'Connecting to the remote…', receiving: 'Receiving objects…', resolving: 'Resolving deltas…',
    checkingOut: 'Checking out files…', opening: 'Opening the cloned repository…' },
  cancelClone: 'Cancel Clone',
  cancelling: 'Cancelling…',
  cancelled: 'Clone cancelled.',
  pickFailed: 'Could not select the save location.',
  failed: 'Could not clone the repository.',
  saved: 'Cloned to this folder',
  close: 'Close',
  openFailed: 'The files were cloned, but Picket could not open the repository.',
  retryOpen: 'Retry Open',
  opening: 'Opening…',
  completed: (name) => `Cloned “${name}” into Picket.`,
  opened: (name) => `Cloned and opened “${name}”.`,
  receipt: 'Cloned',
} };

export const repositoryCloneZh: RepositoryCloneMessages = { repositoryClone: {
  menu: '克隆远程仓库…',
  title: '克隆远程仓库',
  viewProgress: '查看克隆进度…',
  viewSaved: '打开已克隆的仓库…',
  url: '仓库地址',
  addressExample: 'https://example.com/team/project.git',
  folderName: '文件夹名',
  location: '保存位置',
  choose: '选择…',
  choosing: '正在选择…',
  chooseLocation: '尚未选择目录',
  destination: (path) => `将保存到 ${path}`,
  submit: '克隆并打开',
  phases: { connecting: '正在连接远端…', receiving: '正在接收对象…', resolving: '正在解析差异…',
    checkingOut: '正在检出文件…', opening: '正在打开已克隆的仓库…' },
  cancelClone: '取消克隆',
  cancelling: '正在取消…',
  cancelled: '已取消克隆。',
  pickFailed: '无法选择保存位置。',
  failed: '无法克隆仓库。',
  saved: '已克隆到此目录',
  close: '关闭',
  openFailed: '文件已保存，但 Picket 暂时无法打开这个仓库。',
  retryOpen: '重试打开',
  opening: '正在打开…',
  completed: (name) => `已克隆「${name}」并加入 Picket。`,
  opened: (name) => `已克隆并打开「${name}」。`,
  receipt: '已克隆',
} };
