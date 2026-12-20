import { Download, RefreshCw, X } from 'lucide-react';
import type { OtaProgressEvent, UpdateCheckResult } from '../../updater/githubUpdater';

interface UpdateBannerProps {
  updateResult: UpdateCheckResult | null;
  otaProgress: OtaProgressEvent | null;
  dismissed: boolean;
  onStartUpdate: () => void;
  onDismiss: () => void;
}

export function UpdateBanner({
  updateResult,
  otaProgress,
  dismissed,
  onStartUpdate,
  onDismiss,
}: UpdateBannerProps) {
  if (!updateResult?.hasUpdate || !updateResult.latest || dismissed) {
    return null;
  }

  const busy =
    otaProgress !== null &&
    (otaProgress.status === 'downloading' ||
      otaProgress.status === 'verifying' ||
      otaProgress.status === 'installing');
  const isError = otaProgress?.status === 'error';

  return (
    <aside className="update-banner" role="status" aria-live="polite" aria-label="Thông báo cập nhật ứng dụng">
      <div className="update-banner-row">
        <div className="update-banner-text">
          <strong>
            <RefreshCw size={14} aria-hidden="true" />
            Đã có bản mới v{updateResult.latest.version}
          </strong>
          <span>{otaProgress ? otaProgress.message : updateResult.latest.changelog}</span>
        </div>

        <div className="update-banner-actions">
          <button
            type="button"
            className="btn btn-primary"
            style={{ padding: '0.35rem 0.7rem', fontSize: '0.76rem', whiteSpace: 'nowrap' }}
            disabled={busy}
            onClick={onStartUpdate}
          >
            <Download size={13} aria-hidden="true" />
            {busy ? `${otaProgress?.progress ?? 0}%` : isError ? 'Thử lại' : 'Cập nhật ngay'}
          </button>
          {!busy && (
            <button
              type="button"
              className="btn btn-icon"
              style={{ minWidth: 28, minHeight: 28, padding: 2 }}
              onClick={onDismiss}
              aria-label="Ẩn thông báo cập nhật"
            >
              <X size={15} />
            </button>
          )}
        </div>
      </div>

      {otaProgress && (otaProgress.status === 'downloading' || otaProgress.status === 'verifying' || otaProgress.status === 'installing') && (
        <div className="update-progress-track" role="progressbar" aria-valuenow={otaProgress.progress} aria-valuemin={0} aria-valuemax={100}>
          <div className="update-progress-fill" style={{ width: `${Math.max(4, otaProgress.progress)}%` }} />
        </div>
      )}
    </aside>
  );
}
