import {
  Flame,
  Moon,
  Phone,
  ShieldCheck,
  Sun,
  Video,
} from 'lucide-react';
import type { ConnectionPhase } from '../../network/types';

interface SanctuaryHeaderProps {
  partnerName: string | null;
  phase: ConnectionPhase;
  safetyFingerprint: string[] | null;
  theme: 'dark' | 'light';
  callActive: boolean;
  onVoiceCall: () => void;
  onVideoCall: () => void;
  onToggleTheme: () => void;
  onOpenSecurity: () => void;
  onPanicWipe: () => void;
}

const PHASE_LABEL: Record<ConnectionPhase, { text: string; dotClass: string }> = {
  disconnected: { text: 'Đã khóa', dotClass: 'error' },
  connecting: { text: 'Đang kết nối...', dotClass: 'waiting' },
  'waiting-partner': { text: 'Phòng chờ 1/2 người', dotClass: 'waiting' },
  handshaking: { text: 'Đang bắt tay ECDH P-256...', dotClass: 'relay' },
  'connected-relay': { text: 'Đã vào phòng (Mã hóa E2EE)', dotClass: 'relay' },
  'connected-p2p': { text: 'P2P Trực Tiếp • Đã xác thực', dotClass: 'p2p' },
  'room-full': { text: 'Phòng đã khóa (2/2)', dotClass: 'error' },
};

export function SanctuaryHeader({
  partnerName,
  phase,
  safetyFingerprint,
  theme,
  callActive,
  onVoiceCall,
  onVideoCall,
  onToggleTheme,
  onOpenSecurity,
  onPanicWipe,
}: SanctuaryHeaderProps) {
  const status = PHASE_LABEL[phase];
  const displayTitle = partnerName ?? 'Người thương';
  const avatarInitial = displayTitle.trim().charAt(0).toUpperCase() || '♥';
  const canCall =
    !callActive &&
    (phase === 'connected-p2p' || phase === 'connected-relay' || phase === 'handshaking');

  return (
    <header className="sanctuary-header">
      <div className="header-identity">
        <div className="partner-avatar" aria-hidden="true">
          {avatarInitial}
        </div>
        <div className="identity-meta">
          <h1 className="identity-title">{displayTitle}</h1>
          <div className="status-pill" role="status" aria-live="polite">
            <span className={`status-dot ${status.dotClass}`} aria-hidden="true" />
            <span>{status.text}</span>
          </div>
        </div>
      </div>

      <div className="header-actions">
        {safetyFingerprint && (
          <button
            type="button"
            className="fingerprint-btn"
            onClick={onOpenSecurity}
            title="Đối chiếu 6 emoji an toàn với người thương"
            aria-label={`Mã an toàn 6 emoji: ${safetyFingerprint.join(' ')}`}
          >
            {safetyFingerprint.join('')}
          </button>
        )}

        <button
          type="button"
          className="btn btn-icon"
          onClick={onVoiceCall}
          disabled={!canCall}
          aria-label="Gọi thoại E2EE"
          title="Gọi thoại trực tiếp P2P"
        >
          <Phone size={18} />
        </button>

        <button
          type="button"
          className="btn btn-icon"
          onClick={onVideoCall}
          disabled={!canCall}
          aria-label="Gọi video HD E2EE"
          title="Gọi video HD trực tiếp P2P"
        >
          <Video size={18} />
        </button>

        <button
          type="button"
          className="btn btn-icon"
          onClick={onOpenSecurity}
          aria-label="Thông tin bảo mật & hướng dẫn kết nối"
          title="Bảo mật & Hướng dẫn"
        >
          <ShieldCheck size={18} />
        </button>

        <button
          type="button"
          className="btn btn-icon"
          onClick={onToggleTheme}
          aria-label={theme === 'dark' ? 'Chuyển giao diện sáng' : 'Chuyển giao diện tối'}
          title={theme === 'dark' ? 'Giao diện sáng' : 'Giao diện tối'}
        >
          {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
        </button>

        <button
          type="button"
          className="btn btn-danger-ghost panic-lock-btn"
          onClick={onPanicWipe}
          aria-label="Khóa và xóa sạch dữ liệu ngay"
          title="Khóa phòng & xóa sạch toàn bộ dữ liệu trên máy này"
        >
          <Flame size={15} aria-hidden="true" />
          <span className="panic-lock-label">Khóa</span>
        </button>
      </div>
    </header>
  );
}
