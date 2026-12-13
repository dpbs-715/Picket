import { Fragment, useRef, useState } from 'react';
import type { CustomActionConfig } from '../../../shared/custom-action-protocol';
import { useI18n } from '../../i18n';
import { Icon, IconButton } from '../../ui/controls';
import { Overlay } from '../../ui/Overlay';
import { Alert } from '../../ui/shadcn/alert';
import { Badge } from '../../ui/shadcn/badge';
import { Button } from '../../ui/shadcn/button';
import { Empty, EmptyDescription, EmptyMedia } from '../../ui/shadcn/empty';
import type { ActionManagerNotice } from '../workbench/types';
import { CustomActionDeleteConfirmation } from './CustomActionDeleteConfirmation';

interface Props {
  repositoryName: string;
  actions: CustomActionConfig[];
  activeActionId: string | null;
  otherRepoCount: number;
  covered?: boolean;
  depth?: number;
  notice?: ActionManagerNotice;
  onDismissNotice(): void;
  onClose(): void;
  onSelectActive(actionId: string | null): void;
  onNewAction(mode: 'manual' | 'create'): void;
  onEditAction(action: CustomActionConfig): void;
  onDeleteAction(actionId: string): void;
  onSyncToAllRepos(action: CustomActionConfig, overwrite: boolean): void;
}

export function CustomActionsManagerModal(props: Props) {
  const { t } = useI18n();
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const deleteTrigger = useRef<HTMLButtonElement>(null);
  const { notice } = props;
  const empty = props.actions.length === 0;
  const createButtons = (
    <div className="row custom-action-create">
      <Button className="secondary compact" onClick={() => props.onNewAction('manual')}>
        <Icon name="plus" />
        {t.actions.modeManual}
      </Button>
      <Button className="primary compact" onClick={() => props.onNewAction('create')}>
        <Icon name="sparkles" />
        {empty ? t.actions.modeCreateWithPi : t.actions.createShortButton}
      </Button>
    </div>
  );

  return (
    <Overlay
      title={t.actions.manageModalTitle}
      covered={props.covered}
      depth={props.depth}
      onClose={props.onClose}
    >
      <div className="custom-action-shell">
        <div className="custom-action-shell-head">
          <div className="custom-action-repo-meta">
            <Icon name="folder" />
            <span className="mono truncate" title={props.repositoryName}>{props.repositoryName}</span>
            {!empty && createButtons}
          </div>

          {notice && (
            <Alert className="action-sync-card" role="status">
              <div className="action-sync-result">
                <span>
                  {notice.kind === 'deleted' ? t.actions.actionDeletedNotice(notice.label) : (
                    <>
                      <strong>{notice.action.label}</strong>:{' '}
                      {t.actions.syncResultSummary(notice.result.added, notice.result.updated, notice.result.skipped)}
                    </>
                  )}
                </span>
                <IconButton icon="close" label={t.common.dismissNotice} onClick={props.onDismissNotice} />
              </div>
              {notice.kind === 'synced' && notice.result.skipped > 0 && (
                <Button className="secondary compact" onClick={() => props.onSyncToAllRepos(notice.action, true)}>
                  {t.actions.syncOverwriteSkippedButton(notice.result.skipped)}
                </Button>
              )}
            </Alert>
          )}
        </div>

        <div className="custom-action-shell-body scroll-area">
          {empty ? (
            <Empty className="model-empty">
              <EmptyMedia className="empty-badge"><Icon name="sparkles" /></EmptyMedia>
              <EmptyDescription className="muted">{t.actions.emptyManagerHint}</EmptyDescription>
              {createButtons}
            </Empty>
          ) : (
            <div className="custom-action-list">
              {props.actions.map((item) => {
                const isActive = props.activeActionId === item.id;
                return (
                  <Fragment key={item.id}>
                    <div className={`custom-action-item ${isActive ? 'is-active' : ''}`}>
                      <Button
                        className="custom-action-item-select"
                        aria-pressed={isActive}
                        onClick={() => {
                          props.onSelectActive(item.id);
                          props.onClose();
                        }}
                      >
                        <span className="custom-action-item-head">
                          <strong className="truncate" title={item.label}>{item.label}</strong>
                          {isActive && <Badge className="model-active-badge">{t.actions.activeBadge}</Badge>}
                        </span>
                        <span className="mono muted small custom-action-item-prompt">{item.prompt}</span>
                      </Button>
                      <div className="model-actions">
                        {props.otherRepoCount > 0 && (
                          <IconButton
                            icon="refresh"
                            className="model-edit"
                            label={t.actions.syncToAllButton}
                            onClick={() => props.onSyncToAllRepos(item, false)}
                          />
                        )}
                        <IconButton
                          icon="pencil"
                          className="model-edit"
                          label={t.actions.editActionLabel(item.label)}
                          onClick={() => props.onEditAction(item)}
                        />
                        <IconButton
                          icon="trash"
                          className="model-delete"
                          label={t.actions.deleteActionLabel(item.label)}
                          aria-haspopup="dialog"
                          onClick={(event) => {
                            deleteTrigger.current = event.currentTarget;
                            setDeleteId(item.id);
                          }}
                        />
                      </div>
                    </div>
                    {deleteId === item.id && (
                      <CustomActionDeleteConfirmation
                        label={item.label}
                        returnFocus={deleteTrigger}
                        onCancel={() => setDeleteId(null)}
                        onConfirm={() => {
                          setDeleteId(null);
                          props.onDeleteAction(item.id);
                        }}
                      />
                    )}
                  </Fragment>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </Overlay>
  );
}
