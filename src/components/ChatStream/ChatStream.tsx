import { useEffect, useRef } from 'react';
import { Lock, UploadCloud } from 'lucide-react';
import type { ChatMessage, ConnectionPhase, FileTransferProgress } from '../../network/types';
import { MessageBubble } from './MessageBubble';

interface ChatStreamProps {
  messages: ChatMessage[];
  transfers: Record<string, FileTransferProgress>;
  phase: ConnectionPhase;
  partnerName: string | null;
  partnerTyping: boolean;
  isDraggingFile: boolean;
  nowMs: number;
  onReply: (message: ChatMessage) => void;
  onReact: (messageId: string, emoji: string) => void;
  onDelete: (messageId: string) => void;
  onCancelTransfer: (transferId: string) => void;
  onOpenGuide: () => void;
}

export function ChatStream({
  messages,
  transfers,
  phase,
  partnerName,
  partnerTyping,
  isDraggingFile,
  nowMs,
  onReply,
  onReact,
  onDelete,
  onCancelTransfer,
  onOpenGuide,
}: ChatStreamProps) {
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, partnerTyping]);

  return (
    <>
      {isDraggingFile && (
        <div className="drop-overlay" aria-hidden="true">
          <UploadCloud size={44} />
          <strong>Thả file vào đây để gửi thẳng P2P</strong>
          <span>Không nén ảnh/video • Không giới hạn dung lượng • Mã hóa AES-256-GCM từng chunk 64 KB</span>
        </div>
      )}

      <div className="chat-stream" role="log" aria-live="polite" aria-label="Cuộc trò chuyện riêng tư">
        {messages.length === 0 ? (
          <div className="empty-state">
            <Lock size={28} style={{ color: 'var(--accent)' }} aria-hidden="true" />
            <h2>
              {phase === 'waiting-partner'
                ? 'Đang chờ người thương vào phòng (1/2)'
                : 'Không gian riêng tư đã sẵn sàng'}
            </h2>
            <p>
              Mọi tin nhắn, ảnh gốc, video, ghi âm và cuộc gọi đều được mã hóa đầu cuối trên thiết bị.
              Máy chủ trung gian hoàn toàn mù dữ liệu.
            </p>
            <button type="button" className="btn btn-secondary" onClick={onOpenGuide}>
              Xem cách kết nối 2 máy & mã an toàn
            </button>
          </div>
        ) : (
          messages.map((message) => {
            const transferId = message.transferId ?? message.attachment?.transferId;
            return (
              <MessageBubble
                key={message.id}
                message={message}
                nowMs={nowMs}
                progress={transferId ? transfers[transferId] : undefined}
                onReply={onReply}
                onReact={onReact}
                onDelete={onDelete}
                onCancelTransfer={onCancelTransfer}
              />
            );
          })
        )}
        <div ref={endRef} />
      </div>

      {partnerTyping && (
        <div className="typing-indicator" aria-live="polite">
          {partnerName ?? 'Người thương'} đang gõ...
        </div>
      )}
    </>
  );
}
