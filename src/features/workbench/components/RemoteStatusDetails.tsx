import { useI18n } from '../../../i18n';
import { describeRemoteStatus } from '../state/remoteStatus';

type RemoteStatus = ReturnType<typeof describeRemoteStatus>;

export function RemoteStatusDetails({ status }: { status: RemoteStatus }) {
  const { t } = useI18n();
  return (
    <div className="remote-status-info">
      {status.tracked ? (
        <>
          <div className="remote-status-target">
            <span className="muted small">{t.header.trackedRemoteBranch}</span>
            <span className="mono remote-status-branch">{status.tracked.branch}</span>
          </div>
          <span className="muted small">{status.summary}</span>
        </>
      ) : (
        <>
          <span>{status.summary}</span>
          {status.reason && <span className="warning small">{status.reason}</span>}
        </>
      )}
    </div>
  );
}
