import { useMemo, useState, type FormEvent } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  Copy,
  Eye,
  EyeOff,
  HardDrive,
  Lock,
  RefreshCw,
  Server,
  Share2,
  ShieldCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { estimateEntropyBits, generateSecretPassphrase } from '../../crypto/e2ee';
import type { NetworkPrivacyMode, RelayMode, SessionConfig } from '../../network/types';
import type { StorageMode } from '../../storage/encryptedVault';

export interface VaultUnlockSubmission {
  config: SessionConfig;
  rememberDevice: boolean;
  quickPin?: string;
}

interface VaultGateProps {
  isUnlocking: boolean;
  errorMessage: string | null;
  onUnlock: (submission: VaultUnlockSubmission) => void;
}

export function VaultGate({ isUnlocking, errorMessage, onUnlock }: VaultGateProps) {
  const [nickname, setNickname] = useState('Anh');
  const [passphrase, setPassphrase] = useState('');
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [relayMode, setRelayMode] = useState<RelayMode>('cloud-247');
  const [customServerUrl, setCustomServerUrl] = useState('');
  const [rememberDevice, setRememberDevice] = useState(true);
  const [quickPin, setQuickPin] = useState('');
  const [storageMode, setStorageMode] = useState<StorageMode>('indexeddb');
  const [networkMode, setNetworkMode] = useState<NetworkPrivacyMode>('stun');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [copied, setCopied] = useState(false);

  const entropy = useMemo(() => estimateEntropyBits(passphrase), [passphrase]);
  const entropyLabel =
    entropy === 0
      ? 'Chưa nhập'
      : entropy < 45
        ? 'Yếu'
        : entropy < 75
          ? 'Khá an toàn'
          : 'Rất mạnh';
  const entropyColor =
    entropy < 45 ? 'var(--danger)' : entropy < 75 ? 'var(--amber)' : 'var(--success)';

  const handleGenerate = () => {
    const next = generateSecretPassphrase(6);
    setPassphrase(next);
    setShowPassphrase(true);
    setCopied(false);
  };

  const handleCopy = async () => {
    if (!passphrase) {
      return;
    }
    try {
      await navigator.clipboard.writeText(passphrase);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be restricted on insecure origins.
    }
  };

  const handleShareInvite = async () => {
    if (!passphrase) {
      return;
    }
    const text = `Mã phòng riêng tư Duo Sanctuary của tụi mình:\n${passphrase}\n(Mở app Duo Sanctuary -> dán mã này 1 lần duy nhất là dùng mãi mãi!)`;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: 'Duo Sanctuary • Mã ghép đôi', text });
        return;
      } catch {
        // User cancelled or share failed; fall back to clipboard.
      }
    }
    await handleCopy();
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const cleanName = nickname.trim() || 'Người thương';
    const cleanPin = quickPin.trim();
    onUnlock({
      config: {
        nickname: cleanName,
        passphrase,
        storageMode,
        networkMode,
        relayMode,
        customServerUrl: relayMode === 'custom-server' ? customServerUrl.trim() || undefined : undefined,
        defaultTimer: 0,
      },
      rememberDevice,
      quickPin: rememberDevice && cleanPin.length > 0 ? cleanPin : undefined,
    });
  };

  const pinInvalid = rememberDevice && quickPin.trim().length > 0 && !/^\d{4}$/.test(quickPin.trim());

  return (
    <main className="gate-shell">
      <section className="gate-card" aria-labelledby="vault-title">
        <div className="gate-brand">
          <img src="/icon.svg" alt="Duo Sanctuary" width={44} height={44} />
          <div>
            <h1 id="vault-title">Duo Sanctuary</h1>
            <p>Ghép đôi 1 lần — mở App là vào thẳng phòng 24/7</p>
          </div>
        </div>

        <div className="gate-guarantees" role="list" aria-label="Cam kết bảo mật">
          <div className="guarantee-chip" role="listitem">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>E2EE AES-256</span>
          </div>
          <div className="guarantee-chip" role="listitem">
            <Lock size={14} aria-hidden="true" />
            <span>Khóa 2/2 người</span>
          </div>
          <div className="guarantee-chip" role="listitem">
            <WifiOff size={14} aria-hidden="true" />
            <span>0 Telemetry</span>
          </div>
        </div>

        {errorMessage && (
          <div className="alert-banner alert-error" role="alert" style={{ marginBottom: '1rem' }}>
            <span>{errorMessage}</span>
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div className="field-group">
            <div className="field-label">
              <label htmlFor="nickname-input">Tên gọi của bạn</label>
              <div className="role-pills">
                <button
                  type="button"
                  className={`role-pill ${nickname === 'Anh' ? 'active' : ''}`}
                  onClick={() => setNickname('Anh')}
                >
                  Anh
                </button>
                <button
                  type="button"
                  className={`role-pill ${nickname === 'Em' ? 'active' : ''}`}
                  onClick={() => setNickname('Em')}
                >
                  Em
                </button>
              </div>
            </div>
            <input
              id="nickname-input"
              className="text-input"
              type="text"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              placeholder="Ví dụ: Anh / Em"
              maxLength={32}
              required
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="passphrase-input">
              <span>Mã phòng chung (E2EE)</span>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ padding: '0.24rem 0.55rem', fontSize: '0.72rem', whiteSpace: 'nowrap', flexShrink: 0 }}
                onClick={handleGenerate}
              >
                <RefreshCw size={12} aria-hidden="true" />
                Tạo mã đôi
              </button>
            </label>
            <div className="passphrase-row">
              <input
                id="passphrase-input"
                className="text-input"
                type={showPassphrase ? 'text' : 'password'}
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="Dán hoặc bấm Tạo mã đôi"
                autoComplete="off"
                spellCheck={false}
                minLength={8}
                required
              />
              <button
                type="button"
                className="btn btn-secondary btn-icon"
                onClick={() => setShowPassphrase((v) => !v)}
                aria-label={showPassphrase ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
              >
                {showPassphrase ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-icon"
                onClick={() => void handleCopy()}
                disabled={!passphrase}
                aria-label="Sao chép mã phòng"
              >
                {copied ? <Check size={16} /> : <Copy size={16} />}
              </button>
            </div>
            <div className="entropy-bar-wrap" aria-live="polite">
              <div className="entropy-track">
                <div
                  className="entropy-fill"
                  style={{
                    width: `${Math.min(100, Math.round((entropy / 100) * 100))}%`,
                    background: entropyColor,
                  }}
                />
              </div>
              <span>
                {entropyLabel} {entropy > 0 ? `(${entropy} bit)` : ''}
              </span>
            </div>
            {passphrase.trim().length >= 8 && (
              <button
                type="button"
                className="btn btn-secondary"
                style={{ marginTop: '0.5rem', width: '100%', fontSize: '0.78rem', padding: '0.45rem' }}
                onClick={() => void handleShareInvite()}
              >
                <Share2 size={14} aria-hidden="true" />
                Chia sẻ mã ghép đôi cho người yêu
              </button>
            )}
          </div>

          <div className="field-group">
            <span className="field-label">Kênh kết nối</span>
            <div className="segment-grid" role="radiogroup" aria-label="Kênh kết nối">
              <button
                type="button"
                role="radio"
                aria-checked={relayMode === 'cloud-247'}
                className={`segment-btn ${relayMode === 'cloud-247' ? 'active' : ''}`}
                onClick={() => setRelayMode('cloud-247')}
              >
                <strong>
                  <Cloud size={14} aria-hidden="true" />
                  Dùng ngay 24/7
                </strong>
                <span>Cloud mù E2EE • Không cần PC</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={relayMode === 'custom-server'}
                className={`segment-btn ${relayMode === 'custom-server' ? 'active' : ''}`}
                onClick={() => setRelayMode('custom-server')}
              >
                <strong>
                  <Server size={14} aria-hidden="true" />
                  Máy chủ riêng
                </strong>
                <span>Tự chạy LAN / VPS cá nhân</span>
              </button>
            </div>

            {relayMode === 'custom-server' && (
              <input
                className="text-input"
                type="url"
                value={customServerUrl}
                onChange={(e) => setCustomServerUrl(e.target.value)}
                placeholder="Để trống nếu mở từ web server, hoặc wss://..."
                style={{ marginTop: '0.5rem', fontSize: '0.82rem', fontFamily: 'var(--font-mono)' }}
              />
            )}
          </div>

          <div className="field-group remember-box">
            <label className="remember-toggle">
              <input
                type="checkbox"
                checked={rememberDevice}
                onChange={(e) => setRememberDevice(e.target.checked)}
              />
              <span>
                <strong>Ghi nhớ ghép đôi trên máy này</strong>
                <small>Lần sau chạm icon App là vào thẳng phòng ngay</small>
              </span>
            </label>

            {rememberDevice && (
              <div style={{ marginTop: '0.6rem' }}>
                <label className="field-label" htmlFor="quick-pin-input">
                  Khóa thêm mã PIN 4 số khi mở App (tùy chọn)
                </label>
                <input
                  id="quick-pin-input"
                  className="text-input pin-quick-input"
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  value={quickPin}
                  onChange={(e) => setQuickPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="Để trống = vào thẳng phòng"
                  style={{ fontFamily: 'var(--font-mono)' }}
                />
                {pinInvalid && (
                  <small style={{ color: 'var(--danger)', fontSize: '0.74rem' }}>
                    PIN phải gồm đúng 4 chữ số hoặc để trống.
                  </small>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            className="advanced-toggle"
            onClick={() => setShowAdvanced((v) => !v)}
            aria-expanded={showAdvanced}
          >
            <span>Tùy chọn nâng cao</span>
            {showAdvanced ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>

          {showAdvanced && (
            <div style={{ marginTop: '0.75rem' }}>
              <div className="field-group">
                <span className="field-label">Lưu trữ tin nhắn trên máy</span>
                <div className="segment-grid" role="radiogroup" aria-label="Chế độ lưu tin nhắn">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={storageMode === 'indexeddb'}
                    className={`segment-btn ${storageMode === 'indexeddb' ? 'active' : ''}`}
                    onClick={() => setStorageMode('indexeddb')}
                  >
                    <strong>
                      <HardDrive size={14} aria-hidden="true" />
                      Kho mã hóa máy
                    </strong>
                    <span>IndexedDB AES-256-GCM</span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={storageMode === 'ram'}
                    className={`segment-btn ${storageMode === 'ram' ? 'active' : ''}`}
                    onClick={() => setStorageMode('ram')}
                  >
                    <strong>
                      <EyeOff size={14} aria-hidden="true" />
                      RAM-Only
                    </strong>
                    <span>Đóng app xóa sạch</span>
                  </button>
                </div>
              </div>

              <div className="field-group">
                <span className="field-label">Chế độ mạng WebRTC</span>
                <div className="segment-grid" role="radiogroup" aria-label="Chế độ mạng WebRTC">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={networkMode === 'stun'}
                    className={`segment-btn ${networkMode === 'stun' ? 'active' : ''}`}
                    onClick={() => setNetworkMode('stun')}
                  >
                    <strong>
                      <Wifi size={14} aria-hidden="true" />
                      4G / Wi-Fi (STUN)
                    </strong>
                    <span>Kết nối xuyên mạng</span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={networkMode === 'zero-stun'}
                    className={`segment-btn ${networkMode === 'zero-stun' ? 'active' : ''}`}
                    onClick={() => setNetworkMode('zero-stun')}
                  >
                    <strong>
                      <ShieldCheck size={14} aria-hidden="true" />
                      Zero-STUN
                    </strong>
                    <span>Thuần LAN / Tailscale</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          <button
            type="submit"
            className="btn btn-primary btn-block"
            style={{ marginTop: '0.75rem' }}
            disabled={isUnlocking || passphrase.trim().length < 8 || pinInvalid}
          >
            <Lock size={16} aria-hidden="true" />
            {isUnlocking ? 'Đang khởi tạo khóa PBKDF2...' : 'Ghép đôi & vào phòng ngay'}
          </button>
        </form>
      </section>
    </main>
  );
}
