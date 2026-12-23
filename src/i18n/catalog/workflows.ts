export interface WorkflowMessages {
  commit: {
    promptToggle: string;
    promptActiveToggle: string;
    promptTooltip: string;
    promptActiveTooltip: string;
    hidePromptLabel: string;
    clearPromptLabel: string;
    promptLabel: string;
    reusePrompt: string;
    copyPromptFailed: string;
    expandPrompt: string;
    collapsePrompt: string;
    promptPlaceholder: string;
    configureModelButton: string;
  };
  actions: {
    customActionBadge: string;
    previewEditAction: string;
    switchBackCPush: string;
    expandActionPreview(label: string): string;
    collapseActionPreview(label: string): string;
    previewContextHint: string;
    newModalTitle: string;
    editModalTitle: string;
    manageModalTitle: string;
    repoScopedNote: string;
    creationModeLabel: string;
    modeManual: string;
    modeCreateWithPi: string;
    createShortButton: string;
    createNeedsModel: string;
    createDescribeLabel: string;
    createDescribePlaceholder: string;
    createContextHint: string;
    createInspectingStatus: string;
    createFailedFallback: string;
    createReplyFailed: string;
    createPromptRequired: string;
    createQuestionsLabel: string;
    answeredQuestionLabel(header: string): string;
    generateButton: string;
    cancelGenerateButton: string;
    labelField: string;
    labelPlaceholder: string;
    promptField: string;
    promptPlaceholder: string;
    thinkingLevelLabel: string;
    thinkingLevelTipText: string;
    followModel: string;
    selectAfterSaveLabel: string;
    syncReposHint(otherRepoCount: number): string;
    syncReposSectionTitle: string;
    syncSelectAllLabel: string;
    syncOnSaveHint: string;
    syncSelectedCount(selected: number, total: number): string;
    syncStatusSynced: string;
    syncStatusWillUpdate: string;
    syncStatusSameName: string;
    syncStatusWillOverwrite: string;
    syncStatusFull: string;
    syncLimitHint(limit: number): string;
    syncToAllButton: string;
    syncResultSummary(added: number, updated: number, skipped: number): string;
    syncOverwriteSkippedButton(skipped: number): string;
    deleteButton: string;
    confirmDeleteAction: string;
    deleteActionConfirm(label: string): string;
    saveButton: string;
    saveAndSyncButton(count: number): string;
    activeBadge: string;
    emptyManagerHint: string;
    editActionLabel(label: string): string;
    deleteActionLabel(label: string): string;
    validationLabelRequired: string;
    validationPromptRequired: string;
    validationDuplicateLabel: string;
    validationBeforeSync: string;
    actionSavedNotice(label: string): string;
    actionSavedWithSyncNotice(label: string, added: number, updated: number, skipped: number): string;
    actionDeletedNotice(label: string): string;
    actionCancelledNotice: string;
  };
}

export const workflowsEn: WorkflowMessages = {
  commit: {
    promptToggle: '+ Prompt',
    promptActiveToggle: 'Prompt',
    promptTooltip: 'Add extra instructions (optional)',
    promptActiveTooltip: 'Extra instructions active (click to focus)',
    hidePromptLabel: 'Hide Extra Instructions',
    clearPromptLabel: 'Clear Extra Instructions',
    promptLabel: 'Extra instructions',
    reusePrompt: 'Reuse',
    copyPromptFailed: 'Could not copy the instructions.',
    expandPrompt: 'Show full instructions',
    collapsePrompt: 'Collapse instructions',
    promptPlaceholder: 'Optional instructions, e.g. split lockfile separately…',
    configureModelButton: 'Configure Model',
  },
  actions: {
    customActionBadge: 'Custom Action',
    previewEditAction: 'Edit',
    switchBackCPush: 'C-Push',
    expandActionPreview: (label) => `Show action prompt: ${label}`,
    collapseActionPreview: (label) => `Hide action prompt: ${label}`,
    previewContextHint: 'Runs with the current branch, checked files, and optional extra instructions.',
    newModalTitle: 'New Custom Action',
    editModalTitle: 'Edit Custom Action',
    manageModalTitle: 'Manage Actions',
    repoScopedNote: 'Bound to this repository',
    creationModeLabel: 'Creation mode',
    modeManual: 'Manual',
    modeCreateWithPi: 'Create with Picket',
    createShortButton: 'Create',
    createNeedsModel: 'Configure a model first so Picket can inspect this repository and draft the button for you.',
    createDescribeLabel: 'Describe what this button should do',
    createDescribePlaceholder: 'e.g. Bump a semver git tag (v0.x.y) and push it to origin, or review open PRs on GitHub…',
    createContextHint: 'Picket inspects your remotes, branches, tags, and built-in Git skills read-only before drafting an editable button.',
    createInspectingStatus: 'Inspecting repository context…',
    createFailedFallback: 'Could not generate button draft. Check your model connection or switch to Manual.',
    createReplyFailed: 'Could not send your answer. Try again.',
    createPromptRequired: 'Describe the workflow you want Picket to generate.',
    createQuestionsLabel: 'Questions about this action',
    answeredQuestionLabel: (header) => `${header}, answered`,
    generateButton: 'Generate Draft',
    cancelGenerateButton: 'Stop Generating',
    labelField: 'Button Label',
    labelPlaceholder: 'e.g. Release Tag, Review PR, Open PR',
    promptField: 'Prompt or Skill Command',
    promptPlaceholder: 'e.g. git tag v0.2.0 and push to origin, or create-pr to main…',
    thinkingLevelLabel: 'Thinking Level',
    thinkingLevelTipText: 'Model default uses the selected model’s thinking level. Any other choice, including Off, applies only to this action.',
    followModel: 'Model default',
    selectAfterSaveLabel: 'Switch to this action after saving',
    syncReposHint: (count) => `${count} other repo${count === 1 ? '' : 's'}`,
    syncReposSectionTitle: 'Sync to other repositories',
    syncSelectAllLabel: 'Select all',
    syncOnSaveHint: 'Synced on save',
    syncSelectedCount: (selected, total) => `${selected}/${total}`,
    syncStatusSynced: 'Synced',
    syncStatusWillUpdate: 'Will update',
    syncStatusSameName: 'Same name',
    syncStatusWillOverwrite: 'Will overwrite',
    syncStatusFull: 'Full',
    syncLimitHint: (limit) => `This repository already has ${limit} custom actions. Delete one before adding another.`,
    syncToAllButton: 'Sync to All Repos',
    syncResultSummary: (added, updated, skipped) => {
      const parts: string[] = [];
      if (added > 0) parts.push(`added to ${added}`);
      if (updated > 0) parts.push(`updated ${updated}`);
      if (skipped > 0) parts.push(`skipped ${skipped}`);
      return parts.length ? `Synced: ${parts.join(', ')}.` : 'Already in all other repos.';
    },
    syncOverwriteSkippedButton: (skipped) => `Overwrite ${skipped}`,
    deleteButton: 'Delete',
    confirmDeleteAction: 'Delete Action',
    deleteActionConfirm: (label) => `Delete “${label}” from this repository? Copies in other repositories will stay.`,
    saveButton: 'Save Action',
    saveAndSyncButton: (count) => `Save & Sync (${count})`,
    activeBadge: 'Active',
    emptyManagerHint: 'No custom actions yet.',
    editActionLabel: (label) => `Edit action ${label}`,
    deleteActionLabel: (label) => `Delete action ${label}`,
    validationLabelRequired: 'Enter a button label.',
    validationPromptRequired: 'Enter a prompt or command for this button.',
    validationDuplicateLabel: 'Another button in this repository already uses that label.',
    validationBeforeSync: 'Fill in both the label and prompt before syncing to other repositories.',
    actionSavedNotice: (label) => `Saved custom action "${label}".`,
    actionSavedWithSyncNotice: (label, added, updated, skipped) => {
      const parts: string[] = [];
      if (added > 0) parts.push(`added to ${added}`);
      if (updated > 0) parts.push(`updated ${updated}`);
      if (skipped > 0) parts.push(`skipped ${skipped}`);
      return parts.length
        ? `Saved "${label}" — synced: ${parts.join(', ')}.`
        : `Saved custom action "${label}".`;
    },
    actionDeletedNotice: (label) => `Deleted custom action "${label}".`,
    actionCancelledNotice: 'Cancelled running custom action.',
  },
};

export const workflowsZh: WorkflowMessages = {
  commit: {
    promptToggle: '+ 补充要求',
    promptActiveToggle: '补充要求',
    promptTooltip: '添加本次补充要求',
    promptActiveTooltip: '编辑本次补充要求',
    hidePromptLabel: '收起补充要求',
    clearPromptLabel: '清空补充要求',
    promptLabel: '补充要求',
    reusePrompt: '重新使用',
    copyPromptFailed: '无法复制补充要求。',
    expandPrompt: '展开补充要求',
    collapsePrompt: '收起补充要求',
    promptPlaceholder: '补充要求（可选），如：lock 文件单独提交…',
    configureModelButton: '配置模型',
  },
  actions: {
    customActionBadge: '自定义按钮',
    previewEditAction: '编辑',
    switchBackCPush: '切回 C-Push',
    expandActionPreview: (label) => `展开按钮指令：${label}`,
    collapseActionPreview: (label) => `收起按钮指令：${label}`,
    previewContextHint: '点击主按钮将自动附带当前分支、已选文件范围和本次补充要求。',
    newModalTitle: '新建自定义按钮',
    editModalTitle: '编辑自定义按钮',
    manageModalTitle: '管理自定义按钮',
    repoScopedNote: '仅绑定当前仓库',
    creationModeLabel: '创建方式',
    modeManual: '手动填写',
    modeCreateWithPi: '跟 Picket 对话创建',
    createShortButton: '对话创建',
    createNeedsModel: '请先配置模型，Picket 才能探测当前仓库上下文并帮你生成按钮草稿。',
    createDescribeLabel: '用自然语言描述你想要的一键流程',
    createDescribePlaceholder: '例如：帮我建个发版打 semver tag 并推送 origin 的按钮，或一键审查 GitHub PR…',
    createContextHint: 'Picket 将只读探测当前仓库远端、分支、Tag 习惯和内置 Git 技能，生成后可自由微调再保存。',
    createInspectingStatus: '正在探测仓库上下文…',
    createFailedFallback: '生成按钮草稿失败，请检查模型连接或切到手动填写。',
    createReplyFailed: '回答发送失败，请重试。',
    createPromptRequired: '请先描述你希望这个按钮执行的流程。',
    createQuestionsLabel: '自定义按钮相关问题',
    answeredQuestionLabel: (header) => `${header}，已回答`,
    generateButton: '生成草稿',
    cancelGenerateButton: '停止生成',
    labelField: '按钮名称',
    labelPlaceholder: '例如：发版打 Tag、审 PR、提 PR',
    promptField: '预设指令或提示词',
    promptPlaceholder: '例如：git tag v0.2.0 && git push origin v0.2.0，或 create-pr to main…',
    thinkingLevelLabel: '思考等级',
    thinkingLevelTipText: '「跟随模型」使用当前模型的默认等级。选择「关闭」或其他等级只对这个按钮生效，不会修改模型设置。',
    followModel: '跟随模型',
    selectAfterSaveLabel: '保存后切换到此按钮',
    syncReposHint: (count) => `其他 ${count} 个仓库`,
    syncReposSectionTitle: '同步到其他仓库',
    syncSelectAllLabel: '全选',
    syncOnSaveHint: '保存时同步',
    syncSelectedCount: (selected, total) => `${selected}/${total}`,
    syncStatusSynced: '已同步',
    syncStatusWillUpdate: '将更新',
    syncStatusSameName: '已有同名',
    syncStatusWillOverwrite: '将覆盖',
    syncStatusFull: '已达上限',
    syncLimitHint: (limit) => `此仓库已达到 ${limit} 个自定义按钮的上限。请先删除一个，再添加新按钮。`,
    syncToAllButton: '同步到所有仓库',
    syncResultSummary: (added, updated, skipped) => {
      const parts: string[] = [];
      if (added > 0) parts.push(`新增 ${added} 个`);
      if (updated > 0) parts.push(`覆盖 ${updated} 个`);
      if (skipped > 0) parts.push(`跳过 ${skipped} 个`);
      return parts.length ? `已同步：${parts.join('，')}。` : '其他仓库均已存在。';
    },
    syncOverwriteSkippedButton: (skipped) => `覆盖 ${skipped} 个`,
    deleteButton: '删除',
    confirmDeleteAction: '删除按钮',
    deleteActionConfirm: (label) => `从当前仓库删除「${label}」？其他仓库中的副本会保留。`,
    saveButton: '保存按钮',
    saveAndSyncButton: (count) => `保存并同步 (${count})`,
    activeBadge: '当前选中',
    emptyManagerHint: '暂无自定义按钮。',
    editActionLabel: (label) => `编辑按钮 ${label}`,
    deleteActionLabel: (label) => `删除按钮 ${label}`,
    validationLabelRequired: '请填写按钮名称。',
    validationPromptRequired: '请填写预设指令或提示词。',
    validationDuplicateLabel: '当前仓库已存在同名按钮，请换一个名称。',
    validationBeforeSync: '请先填好按钮名称和指令再同步到其他仓库。',
    actionSavedNotice: (label) => `已保存自定义按钮「${label}」。`,
    actionSavedWithSyncNotice: (label, added, updated, skipped) => {
      const parts: string[] = [];
      if (added > 0) parts.push(`新增 ${added} 个`);
      if (updated > 0) parts.push(`更新 ${updated} 个`);
      if (skipped > 0) parts.push(`跳过 ${skipped} 个`);
      return parts.length
        ? `已保存「${label}」，已同步：${parts.join('，')}。`
        : `已保存自定义按钮「${label}」。`;
    },
    actionDeletedNotice: (label) => `已删除自定义按钮「${label}」。`,
    actionCancelledNotice: '已取消正在执行的自定义按钮。',
  },
};
