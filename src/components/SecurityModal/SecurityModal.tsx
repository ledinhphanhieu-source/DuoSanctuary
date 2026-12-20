import { useEffect, useRef, useState } from 'react';
import { Check, Download, KeyRound, LogOut, RefreshCw, Share2, ShieldCheck, X } from 'lucide-react';
import { GITHUB_REPO } from '../../config/appMeta';
import type { NetworkPrivacyMode, RelayMode } from '../../network/types';
import type { StorageMode } from '../../storage/encryptedVault';
import {
  getInstalledAppVersion,
  type OtaProgressEvent,
  type UpdateCheckResult,
} from '../../updater/githubUpdater';

interface SecurityModalProps {
  isOpen: boolean;
  roomHashPrefix: string;
  passphrase: string;
  safetyFingerprint: string[] | null;
  storageMode: StorageMode;
  networkMode: NetworkPrivacyMode;
  relayMode: RelayMode;
  pinEnabled: boolean;
  updateResult: UpdateCheckResult | null;
  otaProgress: OtaProgressEvent | null;
  checkingUpdate: boolean;
  autoUpdateEnabled: boolean;
  onToggleAutoUpdate: (enabled: boolean) => void;
  onCheckUpdate: () => void;
  onStartUpdate: () => void;
  onSavePin: (pin: string | null) => Promise<void>;
  onUnpair: () => void;
  onClose: () => void;
}

export function SecurityModal({
  isOpen,
  roomHashPrefix,
  passphrase,
  safetyFingerprint,
  storageMode,
  networkMode,
  relayMode,
  pinEnabled,
  updateResult,
  otaProgress,
  checkingUpdate,
  autoUpdateEnabled,
  onToggleAutoUpdate,
  onCheckUpdate,
  onStartUpdate,
  onSavePin,
  onUnpair,
  onClose,
}: SecurityModalProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState(false);
  const [pinDraft, setPinDraft] = useState('');
  const [pinStatus, setPinStatus] = useState<string | null>(null);
  const installed = getInstalledAppVersion();

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setPinStatus(null);
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  const handleShare = async () => {
    const text = `Mã phòng riêng tư Duo Sanctuary:\n${passphrase}\n(Mở app Duo Sanctuary -> dán mã này 1 lần là vào thẳng phòng 24/7!)`;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: 'Duo Sanctuary • Mã ghép đôi', text });
        return;
      } catch {
        // Fallback to clipboard copy.
      }
    }
    try {
      await navigator.clipboard.writeText(passphrase);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failure.
    }
  };

  const handleApplyPin = async () => {
    if (!/^\d{4}$/.test(pinDraft)) {
      setPinStatus('Mã PIN cần đúng 4 chữ số.');
      return;
    }
    try {
      await onSavePin(pinDraft);
      setPinDraft('');
      setPinStatus('Đã bật khóa PIN 4 số khi mở app.');
    } catch (err) {
      setPinStatus(err instanceof Error ? err.message : 'Không thể lưu PIN.');
    }
  };

  const handleDisablePin = async () => {
    try {
      await onSavePin(null);
      setPinStatus('Đã tắt PIN — mở app sẽ vào thẳng phòng.');
    } catch {
      setPinStatus('Không thể tắt PIN.');
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="security-modal-title"
      onClick={onClose}
    >
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 id="security-modal-title">
            <ShieldCheck size={20} style={{ color: 'var(--success)' }} aria-hidden="true" />
            Bảo mật & Cài đặt phòng
          </h2>
          <button
            ref={closeRef}
            type="button"
            className="btn btn-icon"
            onClick={onClose}
            aria-label="Đóng hộp thoại bảo mật"
          >
            <X size={18} />
          </button>
        </div>

        <p style={{ margin: '0 0 0.5rem', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
          Khi cả hai cùng online, hãy đối chiếu 6 emoji này giống nhau trên hai máy để xác nhận không có ai nghe lén (MITM):
        </p>

        <div
          className="fingerprint-showcase"
          aria-label={
            safetyFingerprint
              ? `6 emoji an toàn: ${safetyFingerprint.join(' ')}`
              : '6 emoji an toàn'
          }
        >
          {safetyFingerprint ? (
            safetyFingerprint.map((emoji, idx) => <span key={`${emoji}-${idx}`}>{emoji}</span>)
          ) : (
            <span style={{ fontSize: '0.9rem', color: 'var(--text-muted)' }}>
              Đang chờ người thương mở app để bắt tay ECDH...
            </span>
          )}
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
          <button type="button" className="btn btn-primary" style={{ flex: 1 }} onClick={() => void handleShare()}>
            {copied ? <Check size={15} /> : <Share2 size={15} />}
            {copied ? 'Đã sao chép mã!' : 'Chia sẻ mã ghép đôi'}
          </button>
          <button type="button" className="btn btn-danger-ghost" onClick={onUnpair}>
            <LogOut size={15} />
            Đổi phòng
          </button>
        </div>

        <div className="guide-block" style={{ marginTop: 0, marginBottom: '0.75rem' }}>
          <strong style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
            <KeyRound size={15} />
            Khóa mở nhanh PIN 4 số: {pinEnabled ? 'Đang bật' : 'Đang tắt (vào thẳng)'}
          </strong>
          <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem' }}>
            <input
              className="text-input pin-quick-input"
              type="password"
              inputMode="numeric"
              maxLength={4}
              value={pinDraft}
              onChange={(e) => setPinDraft(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="PIN 4 số mới"
              style={{ fontFamily: 'var(--font-mono)', padding: '0.45rem 0.65rem' }}
            />
            <button
              type="button"
              className="btn btn-secondary"
              style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
              onClick={() => void handleApplyPin()}
            >
              Lưu PIN
            </button>
            {pinEnabled && (
              <button
                type="button"
                className="btn btn-secondary"
                style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                onClick={() => void handleDisablePin()}
              >
                Tắt
              </button>
            )}
          </div>
          {pinStatus && (
            <div style={{ marginTop: '0.35rem', fontSize: '0.76rem', color: 'var(--amber)' }}>
              {pinStatus}
            </div>
          )}
        </div>

        <div className="guide-block" style={{ marginTop: 0, marginBottom: '0.75rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
            <strong style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <RefreshCw size={15} />
              Cập nhật ứng dụng (GitHub OTA)
            </strong>
            <span style={{ fontSize: '0.75rem', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
              v{installed.version} (Build {installed.versionCode})
            </span>
          </div>

          <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
            Nguồn phát hành: <code>ledinhphanhieu-source/{GITHUB_REPO}</code>
          </div>

          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.55rem' }}>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={checkingUpdate}
              onClick={onCheckUpdate}
            >
              <RefreshCw size={14} aria-hidden="true" />
              {checkingUpdate ? 'Đang kiểm tra...' : 'Kiểm tra cập nhật'}
            </button>

            {updateResult?.hasUpdate && updateResult.latest && (
              <button type="button" className="btn btn-primary" onClick={onStartUpdate}>
                <Download size={14} aria-hidden="true" />
                Tải &amp; cài v{updateResult.latest.version}
              </button>
            )}
          </div>

          {updateResult && !updateResult.hasUpdate && !updateResult.error && (
            <div style={{ marginTop: '0.4rem', fontSize: '0.76rem', color: 'var(--success)' }}>
              ✓ Bạn đang dùng phiên bản mới nhất.
            </div>
          )}
          {updateResult?.hasUpdate && updateResult.latest && (
            <div style={{ marginTop: '0.4rem', fontSize: '0.76rem', color: 'var(--amber)' }}>
              Bản mới v{updateResult.latest.version}: {updateResult.latest.changelog}
            </div>
          )}
          {updateResult?.error && (
            <div style={{ marginTop: '0.4rem', fontSize: '0.76rem', color: 'var(--danger)' }}>
              {updateResult.error}
            </div>
          )}
          {otaProgress && (
            <div style={{ marginTop: '0.45rem' }}>
              <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', marginBottom: '0.25rem' }}>
                {otaProgress.message}
              </div>
              {(otaProgress.status === 'downloading' ||
                otaProgress.status === 'verifying' ||
                otaProgress.status === 'installing') && (
                <div className="update-progress-track">
                  <div
                    className="update-progress-fill"
                    style={{ width: `${Math.max(4, otaProgress.progress)}%` }}
                  />
                </div>
              )}
            </div>
          )}

          <label className="remember-toggle" style={{ marginTop: '0.6rem', alignItems: 'center' }}>
            <input
              type="checkbox"
              checked={autoUpdateEnabled}
              onChange={(e) => onToggleAutoUpdate(e.target.checked)}
            />
            <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
              Tự động kiểm tra bản mới khi mở App
            </span>
          </label>
        </div>

        <div className="spec-list">
          <div className="spec-item">
            <span>Kênh kết nối</span>
            <code>{relayMode === 'cloud-247' ? 'Cloud Mù E2EE 24/7 (MQTT-WSS)' : 'Máy chủ riêng (LAN/VPS)'}</code>
          </div>
          <div className="spec-item">
            <span>Khóa từ mật khẩu chung</span>
            <code>PBKDF2-SHA256 (310.000 vòng)</code>
          </div>
          <div className="spec-item">
            <span>Bắt tay Forward Secrecy</span>
            <code>ECDH P-256 + HKDF-SHA256</code>
          </div>
          <div className="spec-item">
            <span>Mã hóa tin nhắn & chunk file</span>
            <code>AES-256-GCM + AAD</code>
          </div>
          <div className="spec-item">
            <span>Cuộc gọi Video / Thoại</span>
            <code>WebRTC DTLS-SRTP P2P</code>
          </div>
          <div className="spec-item">
            <span>Mã phòng mù (Blind ID)</span>
            <code>{roomHashPrefix}...</code>
          </div>
          <div className="spec-item">
            <span>Lưu trữ trên máy này</span>
            <code>{storageMode === 'indexeddb' ? 'IndexedDB AES-256-GCM' : 'RAM-Only (Tàng hình)'}</code>
          </div>
          <div className="spec-item">
            <span>Chế độ mạng WebRTC</span>
            <code>{networkMode === 'zero-stun' ? 'Zero-STUN (Thuần LAN/VPN)' : 'STUN Cloudflare'}</code>
          </div>
        </div>
      </div>
    </div>
  );
}
