import type { RefCallback } from 'react';
import { useI18n } from '../../../i18n';
import { Icon, IconButton } from '../../../ui/controls';
import { SearchInput } from '../../../ui/searchInput';
import { Button } from '../../../ui/shadcn/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../../../ui/shadcn/dropdown-menu';

interface FetchProps {
  remotes: string[];
  fetching: boolean;
  onFetch?(remote: string): void;
}

function FetchUpdates({ remotes, fetching, onFetch }: FetchProps) {
  const { t: { localGit: copy } } = useI18n();
  const disabled = fetching || !onFetch || !remotes.length;
  const single = remotes.length === 1 ? remotes[0] : undefined;
  const trigger = <IconButton icon={fetching ? 'loader' : 'cloudDownload'} busy={fetching} className="branch-picker-fetch" label={copy.fetchUpdates}
    title={single ? copy.fetchRemote(single) : copy.fetchUpdates} disabled={disabled}
    onClick={single ? () => onFetch?.(single) : undefined} />;
  if (remotes.length <= 1) return trigger;
  return <DropdownMenu modal={false}>
    <DropdownMenuTrigger disabled={disabled} render={trigger} />
    <DropdownMenuContent className="popover branch-action-menu" side="bottom" align="end" data-branch-picker-child
      aria-label={copy.chooseFetchRemote}>
      {remotes.map((name) => <DropdownMenuItem key={name} disabled={disabled} title={copy.fetchRemote(name)}
        onClick={() => onFetch?.(name)}><span className="mono truncate">{name}</span></DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>;
}

export function BranchPickerToolbar({ resultsId, query, onSearch, inputRef, actions }: {
  resultsId: string;
  query: string;
  onSearch(query: string): void;
  inputRef?: RefCallback<HTMLInputElement>;
  actions?: FetchProps & { createDisabled: boolean; createBranch(): void; createWorktree(): void };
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
      {actions && <FetchUpdates remotes={actions.remotes} fetching={actions.fetching} onFetch={actions.onFetch} />}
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
