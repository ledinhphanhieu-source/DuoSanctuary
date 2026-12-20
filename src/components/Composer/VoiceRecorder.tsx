import { useEffect, useRef, useState } from 'react';
import { Mic, Send, Trash2 } from 'lucide-react';

interface VoiceRecorderProps {
  onSendVoice: (blob: Blob, durationSec: number) => void;
  onRecordingChange: (recording: boolean) => void;
  onError: (message: string) => void;
}

export function VoiceRecorder({ onSendVoice, onRecordingChange, onError }: VoiceRecorderProps) {
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number>(0);
  const discardRef = useRef<boolean>(false);

  useEffect(() => {
    if (!isRecording) {
      return;
    }
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startedAtRef.current) / 1000));
    }, 500);
    return () => window.clearInterval(timer);
  }, [isRecording]);

  useEffect(() => {
    return () => {
      discardRef.current = true;
      recorderRef.current?.stop();
      streamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  const stopTracks = () => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  };

  const startRecording = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onError('Ghi âm yêu cầu trình duyệt hỗ trợ MediaRecorder trên HTTPS hoặc localhost.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      discardRef.current = false;

      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : '';

      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const durationSec = Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000));
        const shouldDiscard = discardRef.current;
        const collected = [...chunksRef.current];
        const finalType = recorder.mimeType || 'audio/webm';
        stopTracks();
        recorderRef.current = null;
        setIsRecording(false);
        setElapsedSec(0);
        onRecordingChange(false);

        if (!shouldDiscard && collected.length > 0) {
          onSendVoice(new Blob(collected, { type: finalType }), durationSec);
        }
      };

      startedAtRef.current = Date.now();
      recorder.start();
      setIsRecording(true);
      onRecordingChange(true);
    } catch {
      onError('Không thể truy cập Micro để ghi âm. Hãy kiểm tra quyền trình duyệt.');
    }
  };

  const cancelRecording = () => {
    discardRef.current = true;
    recorderRef.current?.stop();
  };

  const finishAndSend = () => {
    discardRef.current = false;
    recorderRef.current?.stop();
  };

  if (!isRecording) {
    return (
      <button
        type="button"
        className="btn btn-icon"
        onClick={() => void startRecording()}
        aria-label="Ghi âm tin nhắn thoại mã hóa"
        title="Gửi ghi âm mã hóa"
      >
        <Mic size={19} />
      </button>
    );
  }

  const mm = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
  const ss = String(elapsedSec % 60).padStart(2, '0');

  return (
    <div className="voice-recording-bar" role="status" aria-live="polite">
      <span className="rec-dot" aria-hidden="true" />
      <span style={{ flex: 1 }}>Đang ghi âm {mm}:{ss}</span>
      <button
        type="button"
        className="btn btn-icon"
        onClick={cancelRecording}
        aria-label="Hủy ghi âm"
        style={{ color: 'var(--danger)' }}
      >
        <Trash2 size={17} />
      </button>
      <button
        type="button"
        className="btn btn-primary"
        onClick={finishAndSend}
        style={{ padding: '0.35rem 0.65rem' }}
        aria-label="Gửi ghi âm"
      >
        <Send size={15} aria-hidden="true" />
        Gửi
      </button>
    </div>
  );
}
