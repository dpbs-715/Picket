import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import { Icon, IconButton, RotatingChevron } from '../../ui/controls';
import { Badge } from '../../ui/shadcn/badge';
import { Button } from '../../ui/shadcn/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '../../ui/shadcn/empty';
import { AnimatedCollapsibleContent, Collapsible, CollapsibleTrigger } from '../../ui/shadcn/collapsible';
import { ProviderDeleteConfirmation } from './ProviderDeleteConfirmation';
import {
  formatTokenCount,
  providerFor,
  resolveDefaultTokenLimits,
  type ModelConfiguration,
  type ProviderConnection,
} from './modelProviders';

interface ModelsSectionProps {
  connections: ProviderConnection[];
  models: ModelConfiguration[];
  activeModelId: string | null;
  onSelectModel(id: string): void;
  onAddProvider(): void;
  onEditProvider(connection: ProviderConnection): void;
  onDeleteProvider(connectionId: string): Promise<void>;
  onAddModel(connection: ProviderConnection): void;
  onEditModel(connection: ProviderConnection, model: ModelConfiguration): void;
  onDeleteModel(id: string): void;
}

export function ModelsSection(props: ModelsSectionProps) {
  const { t } = useI18n();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [deletion, setDeletion] = useState<{ id: string; phase: 'confirm' | 'deleting' } | null>(null);
  const deleteTrigger = useRef<HTMLButtonElement>(null);
  const deleteInFlight = useRef(false);

  useEffect(() => {
    if (deletion?.phase === 'confirm' && !props.connections.some((c) => c.id === deletion.id)) {
      setDeletion(null);
    }
  }, [deletion, props.connections]);

  async function deleteConfirmedConnection(connectionId: string) {
    if (deleteInFlight.current || deletion?.id !== connectionId) return;
    deleteInFlight.current = true;
    setDeletion({ id: connectionId, phase: 'deleting' });
    try {
      await props.onDeleteProvider(connectionId);
    } finally {
      deleteInFlight.current = false;
      setDeletion(null);
    }
  }

  return (
    <section id="settings-models-section" className="settings-tab-section">
      <div className="section-heading">
        <div className="row">
          <h2>{t.settings.modelsHeading}</h2>
          <Badge className="model-count mono">{props.models.length}</Badge>
        </div>
        {props.connections.length > 0 && (
          <Button className="secondary compact" onClick={props.onAddProvider}>
            <Icon name="plus" />{t.settings.addProvider}
          </Button>
        )}
      </div>

      {!props.connections.length ? (
        <Empty className="model-empty">
          <EmptyMedia className="empty-badge"><Icon name="cpu" /></EmptyMedia>
          <EmptyHeader className="empty-copy"><EmptyTitle className="empty-title">{t.settings.noModelsConfigured}</EmptyTitle></EmptyHeader>
          <Button className="primary model-empty-action" onClick={props.onAddProvider}>
            {t.settings.addFirstProvider}
          </Button>
        </Empty>
      ) : (
        <div className="provider-list">
          {props.connections.map((conn) => {
            const childModels = props.models.filter((item) => item.connectionId === conn.id);
            const isExpanded = !collapsed[conn.id];
            const providerDefaults = providerFor(conn.provider);
            const providerLabel = t.providers[conn.provider];
            const includesActive = childModels.some((item) => item.id === props.activeModelId);
            const confirmingDelete = deletion?.id === conn.id;

            return (
              <Collapsible className="provider-card" key={conn.id} data-connection-id={conn.id} open={isExpanded}
                onOpenChange={(open) => setCollapsed((prev) => ({ ...prev, [conn.id]: !open }))}>
                <div className="provider-card-header">
                  <CollapsibleTrigger className="provider-card-toggle" aria-label={t.settings.toggleConnectionLabel(conn.name, isExpanded)}>
                    <RotatingChevron open={isExpanded} />
                    <span className="provider-card-title-group min-width-zero">
                      <strong className="truncate">{conn.name}</strong>
                      <span className="provider-card-subline">
                        <span className="model-provider">{providerLabel}</span>
                        {providerDefaults.needsKey && conn.keyHint && (
                          <>
                            <span className="model-sep" aria-hidden="true">·</span>
                            <span className="mono model-key-hint">{conn.keyHint}</span>
                          </>
                        )}
                        {!isExpanded && (
                          <>
                            <span className="model-sep" aria-hidden="true">·</span>
                            <span className="muted small">{t.settings.connectionModelCount(childModels.length)}</span>
                          </>
                        )}
                      </span>
                    </span>
                  </CollapsibleTrigger>
                  <div className="model-actions">
                    <IconButton
                      icon="pencil"
                      className="model-edit"
                      label={t.settings.editConnectionLabel(conn.name)}
                      onClick={() => props.onEditProvider(conn)}
                    />
                    <IconButton
                      icon="trash"
                      className="model-delete"
                      label={t.settings.deleteConnectionLabel(conn.name)}
                      aria-haspopup="dialog"
                      disabled={deletion?.phase === 'deleting'}
                      onClick={(event) => {
                        deleteTrigger.current = event.currentTarget;
                        setDeletion({ id: conn.id, phase: 'confirm' });
                      }}
                    />
                  </div>
                </div>

                {confirmingDelete && (
                  <ProviderDeleteConfirmation
                    name={conn.name}
                    modelCount={childModels.length}
                    includesActive={includesActive}
                    deleting={deletion.phase === 'deleting'}
                    returnFocus={deleteTrigger}
                    onCancel={() => setDeletion(null)}
                    onConfirm={() => void deleteConfirmedConnection(conn.id)}
                  />
                )}

                <AnimatedCollapsibleContent>
                  <div className="provider-card-body">
                    {childModels.length === 0 ? (
                      <EmptyDescription className="muted help provider-empty-note">{t.settings.emptyConnectionHint}</EmptyDescription>
                    ) : (
                      <div className="provider-model-list">
                        {childModels.map((model) => {
                          const active = model.id === props.activeModelId;
                          const effectiveFormat = model.apiFormat ?? providerDefaults.defaultApiFormat;
                          const formatShort = t.apiFormats[effectiveFormat].short;
                          const showFormat = conn.provider === 'custom' || effectiveFormat !== providerDefaults.defaultApiFormat;
                          const fallbackLimits = resolveDefaultTokenLimits(conn.provider, effectiveFormat);
                          const contextWindow = model.contextWindow ?? fallbackLimits.contextWindow;
                          const maxOutputTokens = model.maxOutputTokens ?? fallbackLimits.maxOutputTokens;
                          const tokenSummary = `${formatTokenCount(contextWindow)}/${formatTokenCount(maxOutputTokens)}`;
                          const detailTitle = t.settings.modelDetailTitle({
                            connectionName: conn.name,
                            providerLabel,
                            formatShort,
                            modelId: model.modelId,
                            contextWindow,
                            maxOutputTokens,
                            baseUrl: conn.baseUrl,
                          });
                          return (
                            <div className={`model-row ${active ? 'is-active' : ''}`} key={model.id}>
                              <Button
                                className="model-select"
                                aria-pressed={active}
                                title={detailTitle}
                                onClick={() => props.onSelectModel(model.id)}
                              >
                                <span className="model-body">
                                  <span className="model-title-row">
                                    <strong className="truncate">{model.name}</strong>
                                    {active && (
                                      <Badge className="model-active-badge">
                                        <span className="status-dot" />{t.settings.activeModelBadge}
                                      </Badge>
                                    )}
                                  </span>
                                  <span className="model-meta-row">
                                    <span className="mono model-id truncate">{model.modelId}</span>
                                    {showFormat && (
                                      <>
                                        <span className="model-sep" aria-hidden="true">·</span>
                                        <span className="model-provider">{formatShort}</span>
                                      </>
                                    )}
                                    <span className="model-sep" aria-hidden="true">·</span>
                                    <span className="mono model-tokens">{tokenSummary}</span>
                                  </span>
                                </span>
                              </Button>
                              <div className="model-actions">
                                <IconButton
                                  icon="pencil"
                                  className="model-edit"
                                  label={t.settings.editModelLabel(model.name)}
                                  onClick={() => props.onEditModel(conn, model)}
                                />
                                <IconButton
                                  icon="trash"
                                  className="model-delete"
                                  label={t.settings.deleteModelLabel(model.name)}
                                  onClick={() => props.onDeleteModel(model.id)}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <Button
                      className="provider-add-model"
                      onClick={() => props.onAddModel(conn)}
                    >
                      <Icon name="plus" />
                      <span>{t.settings.addChildModel}</span>
                    </Button>
                  </div>
                </AnimatedCollapsibleContent>
              </Collapsible>
            );
          })}
        </div>
      )}
    </section>
  );
}
