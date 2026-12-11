import type { RefCallback } from 'react';
import { useI18n } from '../../../i18n';
import { Icon, IconButton } from '../../../ui/controls';
import { SearchInput } from '../../../ui/searchInput';
import { Button } from '../../../ui/shadcn/button';

export function BranchPickerToolbar({ resultsId, query, onSearch, inputRef, actions }: {
  resultsId: string;
  query: string;
  onSearch(query: string): void;
  inputRef?: RefCallback<HTMLInputElement>;
  actions?: { fetchDisabled: boolean; createDisabled: boolean; fetch(): void; createBranch(): void; createWorktree(): void };
}) {
  const { t } = useI18n();
  const c = t.localGit;
  return <div className="branch-picker-toolbar">
    <div className="branch-picker-search-row">
      <SearchInput className="branch-picker-search" label={c.searchBranches} clearLabel={c.clearBranchSearch}
        aria-controls={resultsId} inputRef={inputRef} value={query} onValueChange={onSearch} maxLength={255} spellCheck={false}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.nativeEvent.isComposing || !query) return;
          event.preventDefault();
          event.stopPropagation();
          onSearch('');
        }} />
      {actions && <IconButton icon="download" className="branch-picker-fetch" label={c.fetchUpdates}
        disabled={actions.fetchDisabled} onClick={actions.fetch} />}
    </div>
    {actions && <div className="branch-picker-shortcuts">
      <Button className="branch-picker-shortcut" data-branch-shortcut="newBranch" disabled={actions.createDisabled} onClick={actions.createBranch}>
        <Icon name="branch" /><span className="truncate">{c.newBranch}</span>
      </Button>
      <Button className="branch-picker-shortcut" data-branch-shortcut="newWorktree" disabled={actions.createDisabled} onClick={actions.createWorktree}>
        <Icon name="folder" /><span className="truncate">{c.newWorktree}</span>
      </Button>
    </div>}
  </div>;
}
