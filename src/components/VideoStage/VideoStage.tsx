import { useEffect, useRef, useState } from 'react';
import {
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  MonitorOff,
  Phone,
  PhoneOff,
  SwitchCamera,
  Video,
  VideoOff,
} from 'lucide-react';
import type { CallState } from '../../network/types';

interface VideoStageProps {
  callState: CallState;
  partnerName: string | null;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  isCompact: boolean;
  onToggleCompact: () => void;
  onAccept: (video: boolean) => void;
  onReject: () => void;
  onHangup: () => void;
  onToggleMute: () => void;
  onToggleCamera: () => void;
  onSwitchCamera: () => void;
  onToggleScreenShare: () => void;
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function VideoStage({
  callState,
  partnerName,
  localStream,
  remoteStream,
  isCompact,
  onToggleCompact,
  onAccept,
  onReject,
  onHangup,
  onToggleMute,
  onToggleCamera,
  onSwitchCamera,
  onToggleScreenShare,
}: VideoStageProps) {
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (remoteVideoRef.current && remoteVideoRef.current.srcObject !== remoteStream) {
      remoteVideoRef.current.srcObject = remoteStream;
    }
  }, [remoteStream, isCompact, callState.status]);

  useEffect(() => {
    if (localVideoRef.current && localVideoRef.current.srcObject !== localStream) {
      localVideoRef.current.srcObject = localStream;
    }
  }, [localStream, isCompact, callState.status]);

  useEffect(() => {
    if (callState.status !== 'connected' || !callState.startedAt) {
      setElapsedSec(0);
      return;
    }
    const start = callState.startedAt;
    const tick = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - start) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [callState.status, callState.startedAt]);

  if (callState.status === 'idle') {
    return null;
  }

  const labelPartner = partnerName ?? 'Người thương';

  if (callState.status === 'incoming') {
    return (
      <div className="incoming-call-bar" role="alertdialog" aria-label="Cuộc gọi đến">
        <div className="incoming-info">
          <div className="incoming-pulse" aria-hidden="true">
            {callState.isVideo ? <Video size={18} /> : <Phone size={18} />}
          </div>
          <div>
            <strong>{labelPartner} đang gọi {callState.isVideo ? 'Video HD' : 'Thoại'}...</strong>
            <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
              Mã hóa trực tiếp DTLS-SRTP • Không qua máy chủ ghi âm
            </div>
          </div>
        </div>
        <div className="incoming-actions">
          <button type="button" className="btn btn-primary" onClick={() => onAccept(true)}>
            <Video size={15} aria-hidden="true" />
            Nhận Video
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => onAccept(false)}>
            <Phone size={15} aria-hidden="true" />
            Chỉ Thoại
          </button>
          <button type="button" className="btn btn-danger" onClick={onReject}>
            <PhoneOff size={15} aria-hidden="true" />
            Từ Chối
          </button>
        </div>
      </div>
    );
  }

  if (isCompact) {
    return (
      <section className="video-stage compact" aria-label="Điều khiển cuộc gọi thu gọn">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <audio
            ref={remoteVideoRef as unknown as React.RefObject<HTMLAudioElement>}
            autoPlay
            playsInline
          />
          <span className="status-dot p2p" aria-hidden="true" />
          <div>
            <strong style={{ fontSize: '0.88rem' }}>{labelPartner}</strong>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
              {callState.status === 'outgoing' ? 'Đang đổ chuông...' : formatDuration(elapsedSec)}
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: '0.4rem' }}>
          <button
            type="button"
            className={`control-circle ${callState.isMuted ? 'active' : ''}`}
            onClick={onToggleMute}
            aria-label={callState.isMuted ? 'Bật micro' : 'Tắt micro'}
          >
            {callState.isMuted ? <MicOff size={16} /> : <Mic size={16} />}
          </button>
          <button
            type="button"
            className="control-circle"
            onClick={onToggleCompact}
            aria-label="Mở rộng màn hình video"
          >
            <Maximize2 size={16} />
          </button>
          <button
            type="button"
            className="control-circle hangup"
            onClick={onHangup}
            aria-label="Kết thúc cuộc gọi"
          >
            <PhoneOff size={16} />
          </button>
        </div>
      </section>
    );
  }

  const hasRemoteVideo =
    remoteStream !== null &&
    remoteStream.getVideoTracks().some((track) => track.readyState === 'live');

  return (
    <section className="video-stage" aria-label="Màn hình cuộc gọi video mã hóa">
      <div className="video-viewport">
        <video
          ref={remoteVideoRef}
          className="remote-video"
          autoPlay
          playsInline
          style={{ opacity: hasRemoteVideo ? 1 : 0 }}
        />

        {!hasRemoteVideo && (
          <div className="video-placeholder" style={{ position: 'absolute' }}>
            <div className="partner-avatar" style={{ width: 64, height: 64, fontSize: '1.5rem' }}>
              {labelPartner.charAt(0).toUpperCase()}
            </div>
            <strong>{labelPartner}</strong>
            <span style={{ fontSize: '0.82rem', color: '#a8998f' }}>
              {callState.status === 'outgoing'
                ? 'Đang chờ người thương bắt máy...'
                : 'Đang kết nối luồng hình ảnh / chỉ thoại'}
            </span>
          </div>
        )}

        <div className="video-overlay-top">
          <div className="call-badge">
            <span className="status-dot p2p" aria-hidden="true" />
            <span>
              {callState.status === 'outgoing' ? 'Đang gọi...' : formatDuration(elapsedSec)}
            </span>
          </div>
          <button
            type="button"
            className="control-circle"
            style={{ width: 34, height: 34 }}
            onClick={onToggleCompact}
            aria-label="Thu gọn video để tiếp tục nhắn tin"
            title="Thu gọn (PiP)"
          >
            <Minimize2 size={15} />
          </button>
        </div>

        <video
          ref={localVideoRef}
          className={`local-video-pip ${callState.isScreenSharing ? 'unmirrored' : ''}`}
          autoPlay
          playsInline
          muted
          style={{ display: callState.isCameraOff && !callState.isScreenSharing ? 'none' : 'block' }}
        />
      </div>

      <div className="video-controls" role="toolbar" aria-label="Thanh điều khiển cuộc gọi">
        <button
          type="button"
          className={`control-circle ${callState.isMuted ? 'active' : ''}`}
          onClick={onToggleMute}
          aria-label={callState.isMuted ? 'Bật micro' : 'Tắt micro'}
          title={callState.isMuted ? 'Bật micro' : 'Tắt micro'}
        >
          {callState.isMuted ? <MicOff size={18} /> : <Mic size={18} />}
        </button>

        <button
          type="button"
          className={`control-circle ${callState.isCameraOff ? 'active' : ''}`}
          onClick={onToggleCamera}
          aria-label={callState.isCameraOff ? 'Bật camera' : 'Tắt camera'}
          title={callState.isCameraOff ? 'Bật camera' : 'Tắt camera'}
        >
          {callState.isCameraOff ? <VideoOff size={18} /> : <Video size={18} />}
        </button>

        <button
          type="button"
          className="control-circle"
          onClick={onSwitchCamera}
          disabled={callState.isCameraOff}
          aria-label="Đổi camera trước hoặc sau"
          title="Đổi camera trước / sau"
        >
          <SwitchCamera size={18} />
        </button>

        {typeof navigator.mediaDevices?.getDisplayMedia === 'function' && (
          <button
            type="button"
            className={`control-circle ${callState.isScreenSharing ? 'active' : ''}`}
            onClick={onToggleScreenShare}
            aria-label={callState.isScreenSharing ? 'Dừng chia sẻ màn hình' : 'Chia sẻ màn hình'}
            title="Chia sẻ màn hình"
          >
            {callState.isScreenSharing ? <MonitorOff size={18} /> : <Monitor size={18} />}
          </button>
        )}

        <button
          type="button"
          className="control-circle hangup"
          onClick={onHangup}
          aria-label="Kết thúc cuộc gọi"
          title="Cúp máy"
        >
          <PhoneOff size={18} />
        </button>
      </div>
    </section>
  );
}
