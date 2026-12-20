import { useRef, useState, type KeyboardEvent } from 'react';
import { Paperclip, Send, X } from 'lucide-react';
import type { ReplyReference, SelfDestructSeconds } from '../../shared/protocol';
import { VoiceRecorder } from './VoiceRecorder';

interface ChatComposerProps {
  replyTo: ReplyReference | null;
  defaultTimer: SelfDestructSeconds;
  onChangeTimer: (timer: SelfDestructSeconds) => void;
  onClearReply: () => void;
  onSendText: (text: string) => void;
  onSendFiles: (files: File[]) => void;
  onSendVoice: (blob: Blob, durationSec: number) => void;
  onTypingChange: (isTyping: boolean) => void;
  onError: (message: string) => void;
}

export function ChatComposer({
  replyTo,
  defaultTimer,
  onChangeTimer,
  onClearReply,
  onSendText,
  onSendFiles,
  onSendVoice,
  onTypingChange,
  onError,
}: ChatComposerProps) {
  const [text, setText] = useState('');
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const typingTimerRef = useRef<number | null>(null);

  const emitTyping = (value: string) => {
    if (typingTimerRef.current !== null) {
      window.clearTimeout(typingTimerRef.current);
    }
    if (value.trim().length > 0) {
      onTypingChange(true);
      typingTimerRef.current = window.setTimeout(() => onTypingChange(false), 1800);
    } else {
      onTypingChange(false);
    }
  };

  const submitMessage = () => {
    const clean = text.trim();
    if (!clean) {
      return;
    }
    onSendText(clean);
    setText('');
    onTypingChange(false);
    if (typingTimerRef.current !== null) {
      window.clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submitMessage();
    }
  };

  return (
    <div className="composer-wrap">
      {replyTo && (
        <div className="reply-banner">
          <div style={{ minWidth: 0 }}>
            <strong>Trả lời {replyTo.senderName}: </strong>
            <span style={{ color: 'var(--text-secondary)' }}>{replyTo.preview}</span>
          </div>
          <button
            type="button"
            className="btn btn-icon"
            style={{ minWidth: 28, minHeight: 28, padding: 2 }}
            onClick={onClearReply}
            aria-label="Hủy trả lời"
          >
            <X size={15} />
          </button>
        </div>
      )}

      <div className="composer-bar">
        {!isRecordingVoice && (
          <>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="*/*"
              className="sr-only"
              aria-label="Chọn file để gửi"
              onChange={(e) => {
                const list = e.target.files ? Array.from(e.target.files) : [];
                if (list.length > 0) {
                  onSendFiles(list);
                }
                e.target.value = '';
              }}
            />

            <button
              type="button"
              className="btn btn-icon"
              onClick={() => fileInputRef.current?.click()}
              aria-label="Đính kèm ảnh, video hoặc file bất kỳ"
              title="Gửi file gốc không giới hạn (P2P E2EE)"
            >
              <Paperclip size={19} />
            </button>

            <select
              className="timer-select"
              value={defaultTimer}
              onChange={(e) => onChangeTimer(Number(e.target.value) as SelfDestructSeconds)}
              aria-label="Thời gian tự hủy tin nhắn"
              title="Hẹn giờ tự hủy tin nhắn"
            >
              <option value={0}>Lưu</option>
              <option value={60}>1p</option>
              <option value={3600}>1g</option>
              <option value={86400}>24g</option>
            </select>

            <textarea
              className="composer-textarea"
              rows={1}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                emitTyping(e.target.value);
              }}
              onKeyDown={handleKeyDown}
              placeholder="Nhắn tin riêng tư..."
              title="Enter để gửi, Shift+Enter xuống dòng"
              aria-label="Nội dung tin nhắn"
            />
          </>
        )}

        <VoiceRecorder
          onSendVoice={onSendVoice}
          onRecordingChange={setIsRecordingVoice}
          onError={onError}
        />

        {!isRecordingVoice && (
          <button
            type="button"
            className="btn btn-primary"
            style={{ minWidth: 42, minHeight: 40, padding: '0 0.75rem' }}
            onClick={submitMessage}
            disabled={text.trim().length === 0}
            aria-label="Gửi tin nhắn"
          >
            <Send size={17} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
