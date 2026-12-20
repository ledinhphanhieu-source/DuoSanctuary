import type { ReplyReference, SelfDestructSeconds } from '../shared/protocol';
import type { StorageMode } from '../storage/encryptedVault';

export type ConnectionPhase =
  | 'disconnected'
  | 'connecting'
  | 'waiting-partner'
  | 'handshaking'
  | 'connected-relay'
  | 'connected-p2p'
  | 'room-full';

export type MessageStatus = 'sending' | 'sent' | 'read';

export type NetworkPrivacyMode = 'stun' | 'zero-stun';

export type RelayMode = 'cloud-247' | 'custom-server';

export interface MessageReaction {
  emoji: string;
  senderName: string;
}

export interface FileAttachmentMeta {
  transferId?: string;
  name: string;
  mimeType: string;
  size: number;
  sha256?: string;
  durationSec?: number;
  isVoiceNote?: boolean;
  isP2p: boolean;
  dataBase64?: string;
}

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  isMine: boolean;
  text?: string;
  attachment?: FileAttachmentMeta;
  objectUrl?: string;
  timestamp: number;
  expiresAt?: number;
  replyTo?: ReplyReference;
  reactions: MessageReaction[];
  status: MessageStatus;
  transferId?: string;
}

export type PersistedChatMessage = Omit<ChatMessage, 'objectUrl'>;

export interface FileTransferProgress {
  transferId: string;
  name: string;
  size: number;
  mimeType: string;
  direction: 'send' | 'receive';
  bytesTransferred: number;
  speedBps: number;
  status: 'transferring' | 'completed' | 'cancelled' | 'error';
  sha256?: string;
  verified?: boolean;
  objectUrl?: string;
  error?: string;
}

export type CallStatus = 'idle' | 'outgoing' | 'incoming' | 'connected';

export interface CallState {
  status: CallStatus;
  callId: string | null;
  isVideo: boolean;
  isMuted: boolean;
  isCameraOff: boolean;
  isScreenSharing: boolean;
  startedAt: number | null;
  error: string | null;
}

export interface SessionConfig {
  nickname: string;
  passphrase: string;
  storageMode: StorageMode;
  networkMode: NetworkPrivacyMode;
  relayMode: RelayMode;
  customServerUrl?: string;
  defaultTimer: SelfDestructSeconds;
}
