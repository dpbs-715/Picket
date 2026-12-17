import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  RUN_COMMAND_LIMITS,
  type DiscoveredRunCommand,
  type DiscoverRunCommandsProgressEvent,
  type DiscoverRunCommandsReply,
  type RunCommandConfig,
} from '../../../shared/run-protocol';
import { useI18n } from '../../i18n';
import { Icon, RotatingChevron } from '../../ui/controls';
import { Overlay } from '../../ui/Overlay';
import { SearchInput } from '../../ui/searchInput';
import { Alert } from '../../ui/shadcn/alert';
import { Badge } from '../../ui/shadcn/badge';
import { Button } from '../../ui/shadcn/button';
import { Checkbox } from '../../ui/shadcn/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../ui/shadcn/collapsible';
import { Empty, EmptyDescription } from '../../ui/shadcn/empty';
import { FieldLabel } from '../../ui/shadcn/field';
import { Progress } from '../../ui/shadcn/progress';
import { Skeleton } from '../../ui/shadcn/skeleton';
import { DiscoverRunCommandRow, DiscoverSpringService } from './DiscoverRunCommandRow';
import {
  commandsToAdd, discoveryRows, discoveryServices, serviceSelectable, serviceSelected, toggleServices,
  type CandidateRow, type DiscoveryService,
} from './discoveryRows';

const DISCOVER_FILTER_THRESHOLD = 6;
const UNGROUPED_KEY = '__ungrouped__';

interface Props {
  repositoryName: string;
  existingCommands: RunCommandConfig[];
  cachedCommands?: DiscoveredRunCommand[];
  onDiscovered?(commands: DiscoveredRunCommand[]): void;
  hasModel: boolean;
  canDiscover: boolean;
  covered?: boolean;
  onClose(): void;
  onConfigureModel(): void;
  onAddManual(): void;
  onDiscover(
    requestId: string,
    onProgress: (event: DiscoverRunCommandsProgressEvent) => void,
  ): Promise<DiscoverRunCommandsReply>;
  onCancelDiscover?(requestId: string): void;
  onAddCommands(commands: RunCommandConfig[]): void;
}

function GroupCheckbox({
  checked,
  indeterminate,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  indeterminate: boolean;
  disabled: boolean;
  label: string;
  onChange(): void;
}) {
  return (
    <Checkbox
      className="file-checkbox"
      checked={checked}
      indeterminate={indeterminate}
      disabled={disabled}
      aria-label={label}
      onClick={(event) => event.stopPropagation()}
      onCheckedChange={onChange}
    />
  );
}

export function DiscoverRunCommandsModal(props: Props) {
  const { t } = useI18n();
  const [scanning, setScanning] = useState(false);
  const [statusLabel, setStatusLabel] = useState('');
  const [scanSteps, setScanSteps] = useState<string[]>([]);
  const [summary, setSummary] = useState('');
  const [rows, setRows] = useState(() => discoveryRows(props.cachedCommands ?? [], props.existingCommands));
  const [showingCache, setShowingCache] = useState(props.cachedCommands !== undefined);
  const [filterQuery, setFilterQuery] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [editingRow, setEditingRow] = useState<CandidateRow | null>(null);
  const [hasScanned, setHasScanned] = useState(showingCache);
  const [error, setError] = useState<string | null>(null);
  const activeRequestRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const confirmedRef = useRef(false);
  const didAutoStartRef = useRef(showingCache);
  const hasCompletedScanRef = useRef(showingCache);
  const propsRef = useRef(props);
  propsRef.current = props;

  const cancelActive = useCallback(() => {
    const rid = activeRequestRef.current;
    if (rid) {
      activeRequestRef.current = null;
      propsRef.current.onCancelDiscover?.(rid);
    }
  }, []);

  const startScan = useCallback(async () => {
    if (!propsRef.current.hasModel || !propsRef.current.canDiscover || activeRequestRef.current) return;
    const requestId = `disc-${crypto.randomUUID().slice(0, 12)}`;
    activeRequestRef.current = requestId;
    setScanning(true);
    setError(null);
    setFilterQuery('');
    setCollapsedGroups({});
    setEditingRow(null);
    setStatusLabel(t.run.discoverScanning);
    setScanSteps([t.run.discoverScanning]);
    try {
      const reply = await propsRef.current.onDiscover(requestId, (event) => {
        if (mountedRef.current && activeRequestRef.current === requestId && event.requestId === requestId) {
          const nextLabel = event.statusLabel?.trim() || t.run.discoverScanning;
          setStatusLabel(nextLabel);
          setScanSteps((prev) => {
            if (prev[prev.length - 1] === nextLabel) return prev;
            return [...prev, nextLabel].slice(-5);
          });
        }
      });
      if (!mountedRef.current || activeRequestRef.current !== requestId) return;
      activeRequestRef.current = null;
      setScanning(false);
      if (reply.status === 'cancelled' || reply.requestId !== requestId) return;
      hasCompletedScanRef.current = true;
      setHasScanned(true);
      setShowingCache(false);
      setSummary(reply.summary);
      setRows(discoveryRows(reply.commands, propsRef.current.existingCommands));
      propsRef.current.onDiscovered?.(reply.commands);
    } catch (err) {
      if (!mountedRef.current || activeRequestRef.current !== requestId) return;
      activeRequestRef.current = null;
      setScanning(false);
      hasCompletedScanRef.current = true;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [t.run.discoverScanning]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      const cancelledInFlight = activeRequestRef.current !== null;
      mountedRef.current = false;
      cancelActive();
      if (cancelledInFlight && !hasCompletedScanRef.current) {
        // React StrictMode development double-invocation cancels Mount #1's auto-started
        // scan while preserving refs and state; reset both so Mount #2 starts cleanly.
        didAutoStartRef.current = false;
        setScanning(false);
      }
    };
  }, [cancelActive]);

  useEffect(() => {
    if (!props.hasModel || !props.canDiscover || didAutoStartRef.current) return;
    didAutoStartRef.current = true;
    void startScan();
  }, [props.canDiscover, props.hasModel, startScan]);

  const services = useMemo(() => discoveryServices(rows), [rows]);
  const selectable = services.filter(serviceSelectable);
  const selectedCount = selectable.filter(serviceSelected).length;
  const selectedRows = rows.filter((row) => row.selected && !row.alreadyAdded);
  const remaining = Math.max(0, RUN_COMMAND_LIMITS.maxPerRepo - props.existingCommands.length);
  const overLimit = selectedRows.length > remaining;
  const hasGroups = services.some((r) => Boolean(r.group));
  const normalizedQuery = filterQuery.trim().toLowerCase();
  const visibleRows = useMemo(() => {
    if (!normalizedQuery) return services;
    return services.filter((service) => service.choices.some((candidate) => {
      // Do not filter the active editor out as the user types.
      const row = candidate.key === editingRow?.key ? editingRow : candidate;
      return `${row.label} ${row.group ?? ''} ${row.cwd ?? ''} ${row.command} ${row.description}`
        .toLowerCase()
        .includes(normalizedQuery);
    }));
  }, [services, normalizedQuery, editingRow]);

  const groupedVisible = useMemo(() => {
    if (!hasGroups) return [];
    const map = new Map<string, { key: string; title: string; rows: DiscoveryService[] }>();
    for (const row of visibleRows) {
      const rawGroup = row.group?.trim() ?? '';
      const key = rawGroup || UNGROUPED_KEY;
      const title = rawGroup || t.run.ungroupedSectionTitle;
      let bucket = map.get(key);
      if (!bucket) {
        bucket = { key, title, rows: [] };
        map.set(key, bucket);
      }
      bucket.rows.push(row);
    }
    const named: Array<{ key: string; title: string; rows: DiscoveryService[] }> = [];
    let ungrouped: { key: string; title: string; rows: DiscoveryService[] } | undefined;
    for (const bucket of map.values()) {
      if (bucket.key === UNGROUPED_KEY) ungrouped = bucket;
      else named.push(bucket);
    }
    if (ungrouped) named.push(ungrouped);
    return named;
  }, [hasGroups, t.run.ungroupedSectionTitle, visibleRows]);

  function toggleSelection(targets: DiscoveryService[]) {
    setRows(toggleServices(rows, targets));
  }

  function toggleGroupCollapse(groupKey: string) {
    setCollapsedGroups((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }));
  }

  function toggleRow(key: string) {
    setRows((prev) =>
      prev.map((row) => (row.key === key && !row.alreadyAdded ? { ...row, selected: !row.selected } : row)),
    );
  }

  function updateRowField(key: string, field: 'label' | 'command', value: string) {
    setError(null);
    setRows((prev) =>
      prev.map((row) => (row.key === key ? { ...row, [field]: value } : row)),
    );
  }

  function handleConfirm() {
    if (confirmedRef.current || overLimit || activeRequestRef.current) return;
    const chosen = commandsToAdd(selectedRows, props.existingCommands);
    confirmedRef.current = true;
    if (chosen.length > 0) {
      props.onAddCommands(chosen);
    }
    props.onClose();
  }

  function finishEditing(action: 'commit' | 'revert') {
    if (action === 'revert' && editingRow) {
      setRows((current) => current.map((item) => item.key === editingRow.key
        ? { ...item, label: editingRow.label, command: editingRow.command } : item));
    }
    setEditingRow(null);
  }

  function renderService(service: DiscoveryService) {
    if (service.choices.length === 1) return renderCandidateRow(service.choices[0]);
    return (
      <DiscoverSpringService key={service.key} service={service} onToggle={() => toggleSelection([service])}>
        {service.choices.map((row) => renderCandidateRow(row, row.profile ?? t.run.discoverProjectDefault))}
      </DiscoverSpringService>
    );
  }

  function renderCandidateRow(row: CandidateRow, optionLabel?: string) {
    return (
      <DiscoverRunCommandRow
        key={row.key}
        row={row}
        optionLabel={optionLabel}
        isEditing={editingRow?.key === row.key}
        onEdit={() => setEditingRow(row)}
        onToggle={() => toggleRow(row.key)}
        onChange={(field, value) => updateRowField(row.key, field, value)}
        onFinish={finishEditing}
      />
    );
  }

  return (
    <Overlay
      title={t.run.discoverModalTitle}
      covered={props.covered}
      onClose={() => {
        cancelActive();
        props.onClose();
      }}
    >
      <div className="custom-action-modal">
        <div className="custom-action-shell-head run-modal-head-row">
          <div className="custom-action-repo-meta min-width-zero">
            <Icon name="folder" />
            <span className="mono truncate">{props.repositoryName}</span>
          </div>
          {!scanning && showingCache && <Badge className="run-added-badge">{t.run.discoverCached}</Badge>}
          {!scanning && ((props.hasModel && props.canDiscover) || showingCache) && (
            <Button className="secondary compact" onClick={() => props.hasModel && props.canDiscover ? void startScan() : props.onConfigureModel()}>
              <Icon name="refresh" />
              <span>{t.run.discoverRescan}</span>
            </Button>
          )}
        </div>

        <div className="custom-action-shell-body scroll-area">
          {!props.hasModel && !hasScanned ? (
            <Empty className="run-discover-empty">
              <EmptyDescription className="muted small">{t.run.discoverNoModelNote}</EmptyDescription>
              <div className="row">
                <Button className="primary" onClick={props.onConfigureModel}>
                  <Icon name="settings" />
                  <span>{t.run.discoverConfigureModel}</span>
                </Button>
                <Button className="secondary" onClick={props.onAddManual}>
                  <Icon name="plus" />
                  <span>{t.run.addManualButton}</span>
                </Button>
              </div>
            </Empty>
          ) : scanning ? (
            <div className="run-discover-scanning" role="status" aria-live="polite">
              <div className="run-scan-status-card">
                <div className="run-scan-status-head">
                  <span className="run-scan-pulse-ring" aria-hidden="true">
                    <Icon name="sparkles" />
                  </span>
                  <div className="run-scan-status-copy min-width-zero">
                    <span className="run-scan-title">{t.run.discoverScanStepsTitle}</span>
                    <span className="run-scan-current mono truncate" title={statusLabel}>
                      {statusLabel || t.run.discoverScanning}
                    </span>
                  </div>
                </div>
                <Progress className="run-scan-progress" value={null} aria-hidden="true" />
                {scanSteps.length > 0 && (
                  <ul className="run-scan-trail">
                    {scanSteps.map((step, idx) => {
                      const isCurrent = idx === scanSteps.length - 1;
                      return (
                        <li key={`${idx}:${step}`} className={`run-scan-step ${isCurrent ? 'is-active' : 'is-done'}`}>
                          {isCurrent ? (
                            <span className="run-scan-step-dot" aria-hidden="true" />
                          ) : (
                            <Icon name="check" className="run-scan-step-check" />
                          )}
                          <span className="mono truncate">{step}</span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="run-scan-skeletons" aria-hidden="true">
                {[0, 1, 2].map((idx) => (
                  <Skeleton key={idx} className="run-scan-skeleton-card" style={{ animationDelay: `${idx * 120}ms` }}>
                    <Skeleton className="run-skel-box" />
                    <div className="run-skel-lines">
                      <Skeleton className="run-skel-line run-skel-title" />
                      <Skeleton className="run-skel-line run-skel-cmd" />
                    </div>
                  </Skeleton>
                ))}
              </div>
            </div>
          ) : (
            <>
              {summary && !error && (
                <p className="run-discover-summary">{summary}</p>
              )}
              {hasScanned && rows.length === 0 && !error && (
                <Empty className="run-discover-empty">
                  <EmptyDescription className="muted small">{t.run.discoverEmptyResult}</EmptyDescription>
                  <Button className="secondary" onClick={props.onAddManual}>
                    <Icon name="plus" />
                    <span>{t.run.addManualButton}</span>
                  </Button>
                </Empty>
              )}
              {rows.length > 0 && (
                <div className="run-discover-list">
                  {services.length >= DISCOVER_FILTER_THRESHOLD && (
                    <SearchInput
                      data-run-discover-filter
                      label={t.run.filterPlaceholder}
                      clearLabel={t.run.filterClearAction}
                      value={filterQuery}
                      onValueChange={setFilterQuery}
                      spellCheck={false}
                    />
                  )}

                  {selectable.length > 1 && (
                    <div className="run-discover-toolbar-row">
                      <FieldLabel className="run-discover-select-all">
                        <GroupCheckbox
                          checked={selectedCount === selectable.length}
                          indeterminate={selectedCount > 0 && selectedCount < selectable.length}
                          disabled={false}
                          label={t.run.discoverSelectAll}
                          onChange={() => toggleSelection(services)}
                        />
                        <span>{t.run.discoverSelectAll}</span>
                      </FieldLabel>
                      <Badge className="run-discover-group-count mono">
                        {selectedCount}/{services.length}
                      </Badge>
                    </div>
                  )}

                  {visibleRows.length === 0 ? (
                    <Empty className="run-discover-empty">
                      <EmptyDescription className="muted small">{t.run.filterEmptyResult(filterQuery.trim())}</EmptyDescription>
                    </Empty>
                  ) : hasGroups ? (
                    groupedVisible.map((bucket) => {
                      const allGroupRows = services.filter(
                        (r) => (r.group?.trim() || UNGROUPED_KEY) === bucket.key,
                      );
                      const groupSelectable = allGroupRows.filter(serviceSelectable);
                      const groupSelectedCount = groupSelectable.filter(serviceSelected).length;
                      const groupAllChecked =
                        groupSelectable.length > 0 && groupSelectedCount === groupSelectable.length;
                      const groupIndeterminate =
                        groupSelectedCount > 0 && groupSelectedCount < groupSelectable.length;
                      const collapsed = Boolean(collapsedGroups[bucket.key]) && !normalizedQuery;

                      return (
                        <Collapsible key={bucket.key} className="run-discover-group" data-discover-group={bucket.key}
                          open={!collapsed} onOpenChange={() => toggleGroupCollapse(bucket.key)}>
                          <div className="run-discover-group-head">
                            <GroupCheckbox
                              checked={groupAllChecked}
                              indeterminate={groupIndeterminate}
                              disabled={groupSelectable.length === 0}
                              label={bucket.title}
                              onChange={() => toggleSelection(allGroupRows)}
                            />
                            <CollapsibleTrigger className="run-discover-group-toggle" data-discover-group-toggle={bucket.key}>
                              <RotatingChevron open={!collapsed} direction="right-down" />
                              <span className="run-discover-group-name truncate">{bucket.title}</span>
                              <Badge className="run-discover-group-count mono">
                                {groupSelectedCount}/{allGroupRows.length}
                              </Badge>
                            </CollapsibleTrigger>
                          </div>
                          <CollapsibleContent className="run-discover-group-list">
                            {bucket.rows.map(renderService)}
                          </CollapsibleContent>
                        </Collapsible>
                      );
                    })
                  ) : (
                    <div className="run-discover-group-list">
                      {visibleRows.map(renderService)}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="overlay-footer">
          {error && <Alert className="form-result danger">{error}</Alert>}
          {!error && !scanning && overLimit && <Alert className="form-result danger">{t.run.discoverRemaining(remaining)}</Alert>}
          <div className="form-actions">
            <Button
              className="secondary"
              onClick={() => {
                cancelActive();
                props.onClose();
              }}
            >
              {scanning ? t.run.discoverCancel : t.common.cancel}
            </Button>
            <Button
              className="primary"
              disabled={scanning || selectedRows.length === 0 || overLimit}
              onClick={handleConfirm}
            >
              {t.run.discoverAddSelected(selectedRows.length)}
            </Button>
          </div>
        </div>
      </div>
    </Overlay>
  );
}
