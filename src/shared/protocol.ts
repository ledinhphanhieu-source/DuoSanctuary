export type KeyMode = 'master' | 'session';

export type SelfDestructSeconds = 0 | 60 | 3600 | 86400;

export interface EncryptedEnvelope {
  id: string;
  senderId: string;
  iv: string;
  ciphertext: string;
  keyMode: KeyMode;
  timestamp: number;
  queueIfOffline: boolean;
}

export type ClientSignalFrame =
  | { type: 'join'; roomHash: string; peerId: string }
  | { type: 'encrypted-envelope'; envelope: EncryptedEnvelope }
  | { type: 'ack-envelope'; ids: string[] }
  | { type: 'ping' };

export type ServerSignalFrame =
  | { type: 'room-state'; peerIds: string[]; queuedEnvelopes: EncryptedEnvelope[] }
  | { type: 'room-full' }
  | { type: 'peer-joined'; peerId: string }
  | { type: 'peer-left'; peerId: string }
  | { type: 'encrypted-envelope'; envelope: EncryptedEnvelope }
  | { type: 'pong' };

export interface ReplyReference {
  id: string;
  senderName: string;
  preview: string;
}

export interface InlineAttachmentPayload {
  name: string;
  mimeType: string;
  size: number;
  dataBase64: string;
  sha256: string;
  durationSec?: number;
  isVoiceNote?: boolean;
}

export interface ChatMessagePayload {
  id: string;
  senderId: string;
  senderName: string;
  text?: string;
  attachment?: InlineAttachmentPayload;
  timestamp: number;
  expiresAt?: number;
  replyTo?: ReplyReference;
}

export type CallIntentAction = 'ring' | 'accept' | 'reject' | 'hangup' | 'busy';

export type InnerPeerPayload =
  | {
      kind: 'ecdh-hello';
      publicKeyJwk: JsonWebKey;
      nickname: string;
    }
  | {
      kind: 'presence-announce';
      publicKeyJwk: JsonWebKey;
      nickname: string;
      replyRequested: boolean;
    }
  | {
      kind: 'peer-bye';
      reason?: 'explicit' | 'lwt';
    }
  | {
      kind: 'chat-message';
      message: ChatMessagePayload;
    }
  | {
      kind: 'reaction';
      messageId: string;
      emoji: string;
      senderName: string;
    }
  | {
      kind: 'read-receipt';
      messageIds: string[];
      readAt: number;
    }
  | {
      kind: 'delete-message';
      messageId: string;
    }
  | {
      kind: 'typing';
      isTyping: boolean;
    }
  | {
      kind: 'rtc-signal';
      description?: RTCSessionDescriptionInit;
      candidate?: RTCIceCandidateInit;
    }
  | {
      kind: 'call-intent';
      action: CallIntentAction;
      video: boolean;
      callId: string;
    };

export type FileControlMessage =
  | {
      kind: 'file-offer';
      transferId: string;
      name: string;
      size: number;
      mimeType: string;
      totalChunks: number;
      chunkSize: number;
      timestamp: number;
      senderId: string;
      senderName: string;
      expiresAt?: number;
      replyTo?: ReplyReference;
    }
  | {
      kind: 'file-complete';
      transferId: string;
      sha256: string;
    }
  | {
      kind: 'file-cancel';
      transferId: string;
      reason?: string;
    };

export function isClientSignalFrame(value: unknown): value is ClientSignalFrame {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  switch (candidate.type) {
    case 'join':
      return (
        typeof candidate.roomHash === 'string' &&
        /^[a-f0-9]{64}$/i.test(candidate.roomHash) &&
        typeof candidate.peerId === 'string' &&
        candidate.peerId.length >= 4 &&
        candidate.peerId.length <= 128
      );
    case 'encrypted-envelope': {
      if (typeof candidate.envelope !== 'object' || candidate.envelope === null) {
        return false;
      }
      const env = candidate.envelope as Record<string, unknown>;
      return (
        typeof env.id === 'string' &&
        env.id.length > 0 &&
        env.id.length <= 128 &&
        typeof env.senderId === 'string' &&
        typeof env.iv === 'string' &&
        typeof env.ciphertext === 'string' &&
        (env.keyMode === 'master' || env.keyMode === 'session') &&
        typeof env.timestamp === 'number' &&
        Number.isFinite(env.timestamp) &&
        typeof env.queueIfOffline === 'boolean'
      );
    }
    case 'ack-envelope':
      return (
        Array.isArray(candidate.ids) &&
        candidate.ids.length <= 200 &&
        candidate.ids.every((id) => typeof id === 'string')
      );
    case 'ping':
      return true;
    default:
      return false;
  }
}
