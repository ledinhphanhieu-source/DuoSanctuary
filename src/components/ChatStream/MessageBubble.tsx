import { useState } from 'react';
import {
  Check,
  CheckCheck,
  Reply,
  SmilePlus,
  Timer,
  Trash2,
} from 'lucide-react';
import type { ChatMessage, FileTransferProgress } from '../../network/types';
import { FileTransferCard } from './FileTransferCard';

const QUICK_REACTIONS = ['❤️', '🥰', '😂', '🥺', '🔥', '👍'] as const;

interface MessageBubbleProps {
  message: ChatMessage;
  nowMs: number;
  progress?: FileTransferProgress;
  onReply: (message: ChatMessage) => void;
  onReact: (messageId: string, emoji: string) => void;
  onDelete: (messageId: string) => void;
  onCancelTransfer: (transferId: string) => void;
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}

function formatCountdown(expiresAt: number, nowMs: number): string {
  const remainingSec = Math.max(0, Math.ceil((expiresAt - nowMs) / 1000));
  if (remainingSec < 60) return `${remainingSec}s`;
  if (remainingSec < 3600) return `${Math.ceil(remainingSec / 60)}p`;
  return `${Math.ceil(remainingSec / 3600)}g`;
}

export function MessageBubble({
  message,
  nowMs,
  progress,
  onReply,
  onReact,
  onDelete,
  onCancelTransfer,
}: MessageBubbleProps) {
  const [showPicker, setShowPicker] = useState(false);

  const groupedReactions = new Map<string, number>();
  for (const r of message.reactions) {
    groupedReactions.set(r.emoji, (groupedReactions.get(r.emoji) ?? 0) + 1);
  }

  return (
    <article className={`msg-row ${message.isMine ? 'mine' : 'partner'}`}>
      <div className="msg-bubble">
        {message.replyTo && (
          <div className="msg-reply-ref">
            <strong>{message.replyTo.senderName}</strong>
            <span>{message.replyTo.preview}</span>
          </div>
        )}

        {message.attachment && (
          <FileTransferCard
            attachment={message.attachment}
            objectUrl={message.objectUrl}
            progress={progress}
            onCancel={onCancelTransfer}
          />
        )}

        {message.text && (
          <div style={{ marginTop: message.attachment ? '0.45rem' : 0 }}>{message.text}</div>
        )}
      </div>

      {groupedReactions.size > 0 && (
        <div className="reaction-strip" aria-label="Cảm xúc">
          {Array.from(groupedReactions.entries()).map(([emoji, count]) => (
            <button
              key={emoji}
              type="button"
              className="reaction-chip"
              onClick={() => onReact(message.id, emoji)}
            >
              {emoji} {count > 1 ? count : ''}
            </button>
          ))}
        </div>
      )}

      <div className="msg-meta">
        <span>{formatTime(message.timestamp)}</span>
        {message.expiresAt && (
          <span
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.15rem', color: 'var(--amber)' }}
            title="Tin nhắn sẽ tự hủy khi hết giờ"
          >
            <Timer size={11} aria-hidden="true" />
            {formatCountdown(message.expiresAt, nowMs)}
          </span>
        )}
        {message.isMine && (
          <span title={message.status === 'read' ? 'Người thương đã xem' : 'Đã gửi mã hóa E2EE'}>
            {message.status === 'read' ? (
              <CheckCheck size={13} style={{ color: 'var(--success)' }} aria-label="Đã xem" />
            ) : (
              <Check size={13} aria-label="Đã gửi" />
            )}
          </span>
        )}
      </div>

      <div className="msg-toolbar" role="group" aria-label="Thao tác tin nhắn">
        <button
          type="button"
          className="btn btn-icon"
          style={{ minWidth: 28, minHeight: 28, padding: 4 }}
          onClick={() => setShowPicker((v) => !v)}
          aria-label="Thả cảm xúc"
        >
          <SmilePlus size={14} />
        </button>
        <button
          type="button"
          className="btn btn-icon"
          style={{ minWidth: 28, minHeight: 28, padding: 4 }}
          onClick={() => onReply(message)}
          aria-label="Trả lời tin nhắn"
        >
          <Reply size={14} />
        </button>
        <button
          type="button"
          className="btn btn-icon"
          style={{ minWidth: 28, minHeight: 28, padding: 4 }}
          onClick={() => onDelete(message.id)}
          aria-label="Xóa tin nhắn hai phía"
        >
          <Trash2 size={14} />
        </button>

        {showPicker && (
          <div className="reaction-picker" role="menu">
            {QUICK_REACTIONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                role="menuitem"
                onClick={() => {
                  onReact(message.id, emoji);
                  setShowPicker(false);
                }}
              >
                {emoji}
              </button>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}
