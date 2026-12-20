import {
  CheckCircle2,
  Download,
  File as FileIcon,
  Film,
  Image as ImageIcon,
  Music,
  X,
} from 'lucide-react';
import { bufferToBase64 } from '../../crypto/e2ee';
import type { FileAttachmentMeta, FileTransferProgress } from '../../network/types';

interface FileTransferCardProps {
  attachment: FileAttachmentMeta;
  objectUrl?: string;
  progress?: FileTransferProgress;
  onCancel?: (transferId: string) => void;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function FileTransferCard({
  attachment,
  objectUrl,
  progress,
  onCancel,
}: FileTransferCardProps) {
  const effectiveUrl = progress?.objectUrl ?? objectUrl;
  const isTransferring = progress?.status === 'transferring';
  const isCancelled = progress?.status === 'cancelled';
  const isError = progress?.status === 'error';
  const pct =
    progress && attachment.size > 0
      ? Math.min(100, Math.round((progress.bytesTransferred / attachment.size) * 100))
      : effectiveUrl
        ? 100
        : 0;

  const isImage = attachment.mimeType.startsWith('image/');
  const isVideo = attachment.mimeType.startsWith('video/');
  const isAudio = attachment.mimeType.startsWith('audio/') || Boolean(attachment.isVoiceNote);
  const sha = progress?.sha256 ?? attachment.sha256;

  const Icon = isImage ? ImageIcon : isVideo ? Film : isAudio ? Music : FileIcon;

  return (
    <div className="file-card">
      {effectiveUrl && isImage && (
        <a href={effectiveUrl} target="_blank" rel="noreferrer" aria-label={`Xem ảnh ${attachment.name}`}>
          <img className="inline-media-img" src={effectiveUrl} alt={attachment.name} loading="lazy" />
        </a>
      )}

      {effectiveUrl && isVideo && (
        <video className="inline-media-video" src={effectiveUrl} controls preload="metadata" />
      )}

      {effectiveUrl && isAudio && (
        <audio className="inline-media-audio" src={effectiveUrl} controls preload="metadata" />
      )}

      <div className="file-header">
        <div className="file-icon-box" aria-hidden="true">
          <Icon size={17} />
        </div>
        <div className="file-info">
          <div className="file-name" title={attachment.name}>
            {attachment.isVoiceNote ? 'Tin nhắn thoại mã hóa' : attachment.name}
          </div>
          <div className="file-sub">
            {formatBytes(attachment.size)}
            {attachment.isP2p ? ' • P2P Gốc' : ' • E2EE Relay'}
            {isTransferring && progress && progress.speedBps > 0
              ? ` • ${formatBytes(progress.speedBps)}/s (${pct}%)`
              : ''}
          </div>
        </div>
        {isTransferring && attachment.transferId && onCancel && (
          <button
            type="button"
            className="btn btn-icon"
            style={{ width: 28, height: 28, minWidth: 28, minHeight: 28, color: 'inherit' }}
            onClick={() => onCancel(attachment.transferId!)}
            aria-label="Hủy truyền file"
            title="Hủy truyền"
          >
            <X size={15} />
          </button>
        )}
      </div>

      {isTransferring && (
        <div className="progress-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div className="progress-fill" style={{ width: `${pct}%` }} />
        </div>
      )}

      {isCancelled && (
        <span style={{ fontSize: '0.75rem', opacity: 0.85 }}>Đã hủy truyền file.</span>
      )}

      {isError && (
        <span style={{ fontSize: '0.75rem', color: '#ffb3b3' }}>
          {progress?.error ?? 'Lỗi truyền file.'}
        </span>
      )}

      <div className="file-footer">
        {sha && !isTransferring && !isError ? (
          <span className="verified-tag" title={`SHA-256: ${sha}`}>
            <CheckCircle2 size={13} aria-hidden="true" />
            <span>SHA-256 hợp lệ</span>
          </span>
        ) : (
          <span>{isTransferring ? 'Đang mã hóa AES-GCM...' : ''}</span>
        )}

        {effectiveUrl && !isCancelled && (
          <button
            type="button"
            className="download-link"
            onClick={() => {
              void (async () => {
                if (window.DuoNative?.saveToDownloads) {
                  try {
                    const buf = await (await fetch(effectiveUrl)).arrayBuffer();
                    const ok = window.DuoNative.saveToDownloads(
                      bufferToBase64(buf),
                      attachment.name,
                      attachment.mimeType || 'application/octet-stream'
                    );
                    if (ok) return;
                  } catch {
                    // Fall through to browser download.
                  }
                }
                const isTouch = window.matchMedia?.('(pointer: coarse)').matches;
                if (isTouch && typeof navigator.share === 'function' && typeof navigator.canShare === 'function') {
                  try {
                    const blob = await (await fetch(effectiveUrl)).blob();
                    const file = new File([blob], attachment.name, { type: attachment.mimeType || blob.type });
                    if (navigator.canShare({ files: [file] })) {
                      await navigator.share({ files: [file], title: attachment.name });
                      return;
                    }
                  } catch {
                    // User cancelled or unsupported; fallback to link download.
                  }
                }
                const link = document.createElement('a');
                link.href = effectiveUrl;
                link.download = attachment.name;
                link.rel = 'noreferrer';
                document.body.appendChild(link);
                link.click();
                link.remove();
              })();
            }}
          >
            <Download size={12} aria-hidden="true" />
            <span>Tải về</span>
          </button>
        )}
      </div>
    </div>
  );
}
