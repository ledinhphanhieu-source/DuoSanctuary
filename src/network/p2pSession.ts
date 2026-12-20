import {
  createRandomId,
  decryptPayload,
  deriveEcdhSession,
  encryptPayload,
  generateEphemeralEcdh,
  type DerivedRoomKeys,
  type EphemeralEcdh,
} from '../crypto/e2ee';
import type {
  CallIntentAction,
  ChatMessagePayload,
  ClientSignalFrame,
  EncryptedEnvelope,
  InnerPeerPayload,
  ReplyReference,
  ServerSignalFrame,
} from '../shared/protocol';
import { EncryptedFileChannel } from './fileChannel';
import { MqttBlindTransport } from './mqttBlindTransport';
import type {
  CallState,
  ConnectionPhase,
  FileTransferProgress,
  NetworkPrivacyMode,
  RelayMode,
} from './types';

const DEFAULT_STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
];

const PRESENCE_RETRY_INTERVAL_MS = 15_000;

export interface P2PSessionOptions {
  relayMode: RelayMode;
  customServerUrl?: string;
  getUnsentMessages?: () => ChatMessagePayload[];
}

export interface P2PSessionCallbacks {
  onPhaseChange: (phase: ConnectionPhase) => void;
  onPartnerIdentity: (partnerName: string | null) => void;
  onSafetyFingerprint: (emojis: string[] | null) => void;
  onChatMessage: (message: ChatMessagePayload) => void;
  onReaction: (messageId: string, emoji: string, senderName: string) => void;
  onReadReceipt: (messageIds: string[]) => void;
  onDeleteMessage: (messageId: string) => void;
  onPartnerTyping: (isTyping: boolean) => void;
  onFileProgress: (progress: FileTransferProgress) => void;
  onFileOffer: (offer: {
    transferId: string;
    name: string;
    size: number;
    mimeType: string;
    timestamp: number;
    senderId: string;
    senderName: string;
    expiresAt?: number;
    replyTo?: ReplyReference;
  }) => void;
  onFileCompleted: (
    transferId: string,
    objectUrl: string,
    sha256: string,
    verified: boolean
  ) => void;
  onFileCancelled: (transferId: string) => void;
  onCallStateChange: (callState: CallState) => void;
  onLocalStream: (stream: MediaStream | null) => void;
  onRemoteStream: (stream: MediaStream | null) => void;
  onError: (message: string) => void;
}

const INITIAL_CALL_STATE: CallState = {
  status: 'idle',
  callId: null,
  isVideo: true,
  isMuted: false,
  isCameraOff: false,
  isScreenSharing: false,
  startedAt: null,
  error: null,
};

function resolveCustomWebSocketUrl(customUrl?: string): string {
  if (customUrl && (customUrl.startsWith('ws://') || customUrl.startsWith('wss://'))) {
    return customUrl;
  }
  if (customUrl && (customUrl.startsWith('http://') || customUrl.startsWith('https://'))) {
    const parsed = new URL(customUrl);
    const proto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${parsed.host}/ws`;
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

export class P2PSession {
  public readonly peerId: string;
  private readonly keys: DerivedRoomKeys;
  private readonly nickname: string;
  private readonly networkMode: NetworkPrivacyMode;
  private readonly options: P2PSessionOptions;
  private readonly callbacks: P2PSessionCallbacks;

  private ws: WebSocket | null = null;
  private mqtt: MqttBlindTransport | null = null;
  private cachedByeEnvelope: EncryptedEnvelope | null = null;
  private pc: RTCPeerConnection | null = null;
  private dataChannel: RTCDataChannel | null = null;
  private readonly fileChannel: EncryptedFileChannel;

  private ecdh: EphemeralEcdh | null = null;
  private sessionKey: CryptoKey | null = null;
  private partnerId: string | null = null;
  private partnerPublicKeyKey: string | null = null;
  private partnerPresent = false;
  private destroyed = false;
  private reconnectTimer: number | null = null;
  private presenceTimer: number | null = null;
  private lwtGraceTimer: number | null = null;
  private ringRetryTimer: number | null = null;
  private reconnectAttempts = 0;
  private readonly seenEnvelopeOrder: string[] = [];
  private readonly seenEnvelopeSet = new Set<string>();

  // W3C Perfect Negotiation state
  private makingOffer = false;
  private ignoreOffer = false;
  private isSettingRemoteAnswerPending = false;
  private pendingCandidates: RTCIceCandidateInit[] = [];

  // Media / Call state
  private callState: CallState = { ...INITIAL_CALL_STATE };
  private localStream: MediaStream | null = null;
  private screenStream: MediaStream | null = null;
  private remoteStream: MediaStream | null = null;
  private facingMode: 'user' | 'environment' = 'user';
  private activeCameraTrack: MediaStreamTrack | null = null;
  private activeAudioTrack: MediaStreamTrack | null = null;

  public constructor(
    keys: DerivedRoomKeys,
    nickname: string,
    networkMode: NetworkPrivacyMode,
    options: P2PSessionOptions,
    callbacks: P2PSessionCallbacks
  ) {
    this.peerId = createRandomId();
    this.keys = keys;
    this.nickname = nickname;
    this.networkMode = networkMode;
    this.options = options;
    this.callbacks = callbacks;

    this.fileChannel = new EncryptedFileChannel({
      getKeys: () => ({ masterKey: this.keys.masterKey, sessionKey: this.sessionKey }),
      onProgress: (p) => this.callbacks.onFileProgress(p),
      onOfferReceived: (offer) => this.callbacks.onFileOffer(offer),
      onFileCompleted: (id, url, sha, verified) =>
        this.callbacks.onFileCompleted(id, url, sha, verified),
      onFileCancelled: (id) => this.callbacks.onFileCancelled(id),
      onEnvelopeReceived: (envelope) => {
        void this.handleEncryptedEnvelope(envelope);
      },
    });
  }

  public async start(): Promise<void> {
    if (this.destroyed) {
      return;
    }
    this.ecdh = await generateEphemeralEcdh();
    if (this.options.relayMode === 'cloud-247') {
      await this.startMqttBlindRelay();
    } else {
      this.connectCustomSocket();
    }
  }

  public isDataChannelOpen(): boolean {
    return this.fileChannel.isOpen();
  }

  public async waitForDataChannel(timeoutMs = 4500): Promise<boolean> {
    if (this.fileChannel.isOpen()) {
      return true;
    }
    if (!this.partnerPresent) {
      return false;
    }
    this.ensurePeerConnection();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && !this.destroyed) {
      if (this.fileChannel.isOpen()) {
        return true;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 150));
    }
    return this.fileChannel.isOpen();
  }

  public isPartnerOnline(): boolean {
    return this.partnerPresent;
  }

  public async sendChatMessage(message: ChatMessagePayload): Promise<void> {
    await this.sendInnerPayload(
      { kind: 'chat-message', message },
      { queueIfOffline: true, preferSessionKey: true }
    );
  }

  public async sendReaction(messageId: string, emoji: string): Promise<void> {
    await this.sendInnerPayload(
      { kind: 'reaction', messageId, emoji, senderName: this.nickname },
      { queueIfOffline: true, preferSessionKey: true }
    );
  }

  public async sendReadReceipt(messageIds: string[]): Promise<void> {
    if (messageIds.length === 0) {
      return;
    }
    await this.sendInnerPayload(
      { kind: 'read-receipt', messageIds, readAt: Date.now() },
      { queueIfOffline: true, preferSessionKey: true }
    );
  }

  public async sendDeleteMessage(messageId: string): Promise<void> {
    await this.sendInnerPayload(
      { kind: 'delete-message', messageId },
      { queueIfOffline: true, preferSessionKey: true }
    );
  }

  public async sendTyping(isTyping: boolean): Promise<void> {
    if (!this.partnerPresent) {
      return;
    }
    await this.sendInnerPayload(
      { kind: 'typing', isTyping },
      { queueIfOffline: false, preferSessionKey: true }
    );
  }

  public async sendP2PFile(
    file: File,
    options: { expiresAt?: number; replyTo?: ReplyReference; transferId?: string } = {}
  ): Promise<string> {
    return this.fileChannel.sendFile(file, this.peerId, this.nickname, options);
  }

  public cancelFileTransfer(transferId: string): void {
    this.fileChannel.cancelTransfer(transferId, true);
  }

  public async startCall(video: boolean): Promise<void> {
    if (!this.partnerPresent) {
      this.callbacks.onError('Người thương hiện chưa mở app. Đợi đối phương online để gọi trực tiếp P2P.');
      return;
    }
    if (this.callState.status !== 'idle') {
      return;
    }

    const callId = createRandomId();
    this.updateCallState({
      status: 'outgoing',
      callId,
      isVideo: video,
      isMuted: false,
      isCameraOff: !video,
      isScreenSharing: false,
      startedAt: null,
      error: null,
    });

    try {
      await this.acquireAndAttachLocalMedia(video);
      this.ensurePeerConnection();
      await this.sendCallIntent('ring', video, callId);
      this.clearRingRetryTimer();
      this.ringRetryTimer = window.setTimeout(() => {
        if (!this.destroyed && this.callState.status === 'outgoing' && this.callState.callId === callId) {
          void this.sendCallIntent('ring', video, callId);
        }
      }, 2500);
    } catch (err) {
      const msg = this.formatMediaError(err);
      this.updateCallState({ ...INITIAL_CALL_STATE, error: msg });
      this.callbacks.onError(msg);
    }
  }

  public async acceptCall(video: boolean): Promise<void> {
    if (this.callState.status !== 'incoming' || !this.callState.callId) {
      return;
    }

    const callId = this.callState.callId;
    try {
      await this.acquireAndAttachLocalMedia(video);
      this.ensurePeerConnection();
      this.updateCallState({
        status: 'connected',
        isVideo: video,
        isCameraOff: !video,
        startedAt: Date.now(),
        error: null,
      });
      await this.sendCallIntent('accept', video, callId);
    } catch (err) {
      const msg = this.formatMediaError(err);
      this.callbacks.onError(msg);
      await this.sendCallIntent('reject', video, callId);
      this.cleanupCallMedia();
    }
  }

  public async rejectCall(): Promise<void> {
    if (!this.callState.callId) {
      return;
    }
    const { callId, isVideo } = this.callState;
    await this.sendCallIntent('reject', isVideo, callId);
    this.cleanupCallMedia();
  }

  public async hangupCall(): Promise<void> {
    if (this.callState.callId) {
      await this.sendCallIntent('hangup', this.callState.isVideo, this.callState.callId);
    }
    this.cleanupCallMedia();
  }

  public toggleMute(): void {
    const nextMuted = !this.callState.isMuted;
    if (this.activeAudioTrack) {
      this.activeAudioTrack.enabled = !nextMuted;
    }
    this.updateCallState({ isMuted: nextMuted });
  }

  public async toggleCamera(): Promise<void> {
    const nextOff = !this.callState.isCameraOff;
    if (this.activeCameraTrack) {
      this.activeCameraTrack.enabled = !nextOff;
      this.updateCallState({ isCameraOff: nextOff, isVideo: !nextOff });
      return;
    }
    if (!nextOff && navigator.mediaDevices?.getUserMedia) {
      try {
        const videoStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: this.facingMode, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        const newTrack = videoStream.getVideoTracks()[0];
        if (newTrack) {
          this.activeCameraTrack = newTrack;
          this.localStream?.addTrack(newTrack);
          if (this.pc) {
            const sender = this.pc.getSenders().find((s) => s.track?.kind === 'video');
            if (sender) {
              await sender.replaceTrack(newTrack);
            } else if (this.localStream) {
              this.pc.addTrack(newTrack, this.localStream);
            }
          }
          this.callbacks.onLocalStream(this.localStream);
          this.updateCallState({ isCameraOff: false, isVideo: true });
        }
      } catch (err) {
        this.callbacks.onError(this.formatMediaError(err));
      }
    }
  }

  public async switchCamera(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia || !this.activeCameraTrack) {
      return;
    }
    const nextFacing: 'user' | 'environment' = this.facingMode === 'user' ? 'environment' : 'user';
    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: nextFacing, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      const nextTrack = nextStream.getVideoTracks()[0];
      if (!nextTrack) {
        return;
      }
      const oldTrack = this.activeCameraTrack;
      if (this.pc) {
        const sender = this.pc.getSenders().find((s) => s.track?.kind === 'video');
        if (sender) {
          await sender.replaceTrack(nextTrack);
        }
      }
      if (this.localStream) {
        this.localStream.removeTrack(oldTrack);
        this.localStream.addTrack(nextTrack);
      }
      oldTrack.stop();
      this.activeCameraTrack = nextTrack;
      this.facingMode = nextFacing;
      this.callbacks.onLocalStream(this.localStream);
    } catch (err) {
      this.callbacks.onError(this.formatMediaError(err));
    }
  }

  public async toggleScreenShare(): Promise<void> {
    if (this.callState.isScreenSharing) {
      this.stopScreenShare();
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia || !this.pc) {
      this.callbacks.onError('Trình duyệt hiện tại không hỗ trợ chia sẻ màn hình.');
      return;
    }
    try {
      const screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const screenTrack = screen.getVideoTracks()[0];
      if (!screenTrack) {
        return;
      }
      this.screenStream = screen;
      screenTrack.onended = () => this.stopScreenShare();

      const sender = this.pc.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) {
        await sender.replaceTrack(screenTrack);
      } else {
        this.pc.addTrack(screenTrack, screen);
      }
      this.updateCallState({ isScreenSharing: true, isVideo: true, isCameraOff: false });
    } catch {
      // User cancelled screen share picker.
    }
  }

  public destroy(): void {
    this.destroyed = true;
    this.stopPresenceLoop();
    this.clearLwtGraceTimer();
    this.clearRingRetryTimer();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.cleanupCallMedia();
    this.fileChannel.destroy();
    this.closePeerConnection();
    if (this.mqtt) {
      this.mqtt.destroy(this.cachedByeEnvelope);
      this.mqtt = null;
    }
    this.cachedByeEnvelope = null;
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.close(1000, 'Locked');
      this.ws = null;
    }
    this.sessionKey = null;
    this.ecdh = null;
    this.seenEnvelopeOrder.length = 0;
    this.seenEnvelopeSet.clear();
  }

  private isPolite(): boolean {
    if (!this.partnerId) {
      return true;
    }
    return this.peerId < this.partnerId;
  }

  private async startMqttBlindRelay(): Promise<void> {
    this.callbacks.onPhaseChange('connecting');
    const transport = new MqttBlindTransport({
      roomHash: this.keys.roomHash,
      peerId: this.peerId,
      buildLastWillEnvelope: async () => {
        const lwtEnv = await this.buildEnvelope({ kind: 'peer-bye', reason: 'lwt' }, false, false);
        this.cachedByeEnvelope = await this.buildEnvelope(
          { kind: 'peer-bye', reason: 'explicit' },
          false,
          false
        );
        return lwtEnv;
      },
      onReady: () => {
        if (!this.partnerPresent) {
          this.callbacks.onPhaseChange('waiting-partner');
        }
        void this.sendPresenceAnnounce(true);
        this.startPresenceLoop();
      },
      onEnvelope: (envelope) => {
        void this.handleEncryptedEnvelope(envelope);
      },
      onDisconnected: () => {
        this.stopPresenceLoop();
        if (!this.destroyed && !this.fileChannel.isOpen()) {
          this.callbacks.onPhaseChange('connecting');
        }
      },
    });
    this.mqtt = transport;
    await transport.start();
  }

  private startPresenceLoop(): void {
    this.stopPresenceLoop();
    this.presenceTimer = window.setInterval(() => {
      if (!this.partnerPresent && this.mqtt?.isReady()) {
        void this.sendPresenceAnnounce(true);
      }
    }, PRESENCE_RETRY_INTERVAL_MS);
  }

  private stopPresenceLoop(): void {
    if (this.presenceTimer !== null) {
      window.clearInterval(this.presenceTimer);
      this.presenceTimer = null;
    }
  }

  private async sendPresenceAnnounce(replyRequested: boolean): Promise<void> {
    if (!this.ecdh) {
      this.ecdh = await generateEphemeralEcdh();
    }
    await this.sendInnerPayload(
      {
        kind: 'presence-announce',
        publicKeyJwk: this.ecdh.publicKeyJwk,
        nickname: this.nickname,
        replyRequested,
      },
      { queueIfOffline: false, preferSessionKey: false }
    );
  }

  private async flushUnsentMessages(): Promise<void> {
    const unsent = this.options.getUnsentMessages?.() ?? [];
    for (const msg of unsent) {
      await this.sendChatMessage(msg);
    }
  }

  private connectCustomSocket(): void {
    if (this.destroyed) {
      return;
    }
    this.callbacks.onPhaseChange('connecting');

    const socket = new WebSocket(resolveCustomWebSocketUrl(this.options.customServerUrl));
    this.ws = socket;

    socket.onopen = () => {
      this.reconnectAttempts = 0;
      this.sendRawSignal({
        type: 'join',
        roomHash: this.keys.roomHash,
        peerId: this.peerId,
      });
    };

    socket.onmessage = (event) => {
      if (typeof event.data !== 'string') {
        return;
      }
      try {
        const frame = JSON.parse(event.data) as ServerSignalFrame;
        void this.handleServerFrame(frame);
      } catch {
        // Ignore malformed server frames.
      }
    };

    socket.onclose = (event) => {
      if (this.destroyed) {
        return;
      }
      if (event.code === 4003) {
        this.callbacks.onPhaseChange('room-full');
        return;
      }
      this.callbacks.onPhaseChange('connecting');
      const delay = Math.min(8000, 1000 * Math.pow(1.6, this.reconnectAttempts));
      this.reconnectAttempts += 1;
      this.reconnectTimer = window.setTimeout(() => this.connectCustomSocket(), delay);
    };

    socket.onerror = () => {
      // onclose handles reconnect cleanly.
    };
  }

  private sendRawSignal(frame: ClientSignalFrame): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(frame));
    }
  }

  private async buildEnvelope(
    payload: InnerPeerPayload,
    queueIfOffline: boolean,
    preferSessionKey: boolean
  ): Promise<EncryptedEnvelope> {
    const useSession = preferSessionKey && this.sessionKey !== null && !queueIfOffline;
    const keyMode: 'master' | 'session' = useSession ? 'session' : 'master';
    const key = useSession && this.sessionKey ? this.sessionKey : this.keys.masterKey;

    const encrypted = await encryptPayload(key, payload);
    return {
      id: createRandomId(),
      senderId: this.peerId,
      iv: encrypted.iv,
      ciphertext: encrypted.ciphertext,
      keyMode,
      timestamp: Date.now(),
      queueIfOffline,
    };
  }

  private async sendInnerPayload(
    payload: InnerPeerPayload,
    options: { queueIfOffline: boolean; preferSessionKey: boolean }
  ): Promise<void> {
    const envelope = await this.buildEnvelope(
      payload,
      options.queueIfOffline,
      options.preferSessionKey
    );

    if (this.options.relayMode === 'cloud-247') {
      this.mqtt?.publishEnvelope(envelope);
    } else {
      this.sendRawSignal({ type: 'encrypted-envelope', envelope });
    }
    if (this.fileChannel.isOpen() && !options.queueIfOffline) {
      this.fileChannel.sendEnvelope(envelope);
    } else if (this.fileChannel.isOpen() && payload.kind === 'chat-message') {
      this.fileChannel.sendEnvelope(envelope);
    }
  }

  private async handleServerFrame(frame: ServerSignalFrame): Promise<void> {
    switch (frame.type) {
      case 'room-full':
        this.callbacks.onPhaseChange('room-full');
        return;

      case 'room-state': {
        if (frame.queuedEnvelopes.length > 0) {
          const ackIds: string[] = [];
          for (const envelope of frame.queuedEnvelopes) {
            await this.handleEncryptedEnvelope(envelope);
            ackIds.push(envelope.id);
          }
          this.sendRawSignal({ type: 'ack-envelope', ids: ackIds });
        }

        if (frame.peerIds.length > 0) {
          this.partnerId = frame.peerIds[0];
          this.partnerPresent = true;
          this.callbacks.onPhaseChange('handshaking');
          await this.sendEcdhHello();
          this.ensurePeerConnection();
        } else {
          this.partnerPresent = false;
          this.callbacks.onPhaseChange('waiting-partner');
        }
        return;
      }

      case 'peer-joined':
        this.partnerId = frame.peerId;
        this.partnerPresent = true;
        this.callbacks.onPhaseChange('handshaking');
        this.ecdh = await generateEphemeralEcdh();
        await this.sendEcdhHello();
        this.ensurePeerConnection();
        return;

      case 'peer-left':
        this.handlePartnerLeft(frame.peerId);
        return;

      case 'encrypted-envelope':
        await this.handleEncryptedEnvelope(frame.envelope);
        if (frame.envelope.queueIfOffline) {
          this.sendRawSignal({ type: 'ack-envelope', ids: [frame.envelope.id] });
        }
        return;

      case 'pong':
        return;
    }
  }

  private clearLwtGraceTimer(): void {
    if (this.lwtGraceTimer !== null) {
      window.clearTimeout(this.lwtGraceTimer);
      this.lwtGraceTimer = null;
    }
  }

  private clearRingRetryTimer(): void {
    if (this.ringRetryTimer !== null) {
      window.clearTimeout(this.ringRetryTimer);
      this.ringRetryTimer = null;
    }
  }

  private markEnvelopeSeen(id: string): boolean {
    if (this.seenEnvelopeSet.has(id)) {
      return false;
    }
    this.seenEnvelopeSet.add(id);
    this.seenEnvelopeOrder.push(id);
    if (this.seenEnvelopeOrder.length > 500) {
      const oldest = this.seenEnvelopeOrder.shift();
      if (oldest) {
        this.seenEnvelopeSet.delete(oldest);
      }
    }
    return true;
  }

  private isP2pAlive(): boolean {
    return this.fileChannel.isOpen() || this.pc?.connectionState === 'connected';
  }

  private handlePartnerLeft(leftPeerId: string): void {
    if (leftPeerId !== this.partnerId) {
      return;
    }
    this.clearLwtGraceTimer();
    this.clearRingRetryTimer();
    this.partnerPresent = false;
    this.partnerId = null;
    this.partnerPublicKeyKey = null;
    this.sessionKey = null;
    this.callbacks.onPartnerIdentity(null);
    this.callbacks.onSafetyFingerprint(null);
    this.callbacks.onPartnerTyping(false);
    this.cleanupCallMedia();
    this.closePeerConnection();
    this.callbacks.onPhaseChange('waiting-partner');
  }

  private async sendEcdhHello(): Promise<void> {
    if (!this.ecdh) {
      this.ecdh = await generateEphemeralEcdh();
    }
    await this.sendInnerPayload(
      {
        kind: 'ecdh-hello',
        publicKeyJwk: this.ecdh.publicKeyJwk,
        nickname: this.nickname,
      },
      { queueIfOffline: false, preferSessionKey: false }
    );
  }

  private async completeEcdhHandshake(
    senderId: string,
    publicKeyJwk: JsonWebKey,
    nickname: string
  ): Promise<void> {
    const jwkId = `${publicKeyJwk.x ?? ''}:${publicKeyJwk.y ?? ''}`;
    const alreadySynced =
      this.partnerPresent &&
      this.partnerId === senderId &&
      this.partnerPublicKeyKey === jwkId &&
      this.sessionKey !== null;

    this.partnerId = senderId;
    this.partnerPresent = true;
    this.callbacks.onPartnerIdentity(nickname);
    if (alreadySynced) {
      this.ensurePeerConnection();
      return;
    }
    this.partnerPublicKeyKey = jwkId;
    if (!this.ecdh) {
      this.ecdh = await generateEphemeralEcdh();
    }
    const derived = await deriveEcdhSession(
      this.ecdh.privateKey,
      publicKeyJwk,
      this.keys.roomHash,
      this.ecdh.publicKeyJwk
    );
    this.sessionKey = derived.sessionKey;
    this.callbacks.onSafetyFingerprint(derived.safetyFingerprint);
    this.callbacks.onPhaseChange(
      this.fileChannel.isOpen() ? 'connected-p2p' : 'connected-relay'
    );
    this.ensurePeerConnection();
  }

  private async handleEncryptedEnvelope(envelope: EncryptedEnvelope): Promise<void> {
    if (envelope.senderId === this.peerId) {
      return;
    }
    if (!this.markEnvelopeSeen(envelope.id)) {
      return;
    }

    const key =
      envelope.keyMode === 'session' && this.sessionKey ? this.sessionKey : this.keys.masterKey;
    let payload: InnerPeerPayload;
    try {
      payload = await decryptPayload<InnerPeerPayload>(key, envelope.iv, envelope.ciphertext);
    } catch {
      if (key !== this.keys.masterKey) {
        try {
          payload = await decryptPayload<InnerPeerPayload>(
            this.keys.masterKey,
            envelope.iv,
            envelope.ciphertext
          );
        } catch {
          return;
        }
      } else {
        return;
      }
    }

    // Strict 2-person lock on serverless pub/sub too: ignore any 3rd peer.
    if (this.partnerPresent && this.partnerId && envelope.senderId !== this.partnerId) {
      return;
    }

    // Any valid frame from the current partner proves they are still alive.
    if (this.partnerId === envelope.senderId && payload.kind !== 'peer-bye') {
      this.clearLwtGraceTimer();
    }

    switch (payload.kind) {
      case 'ecdh-hello':
        await this.completeEcdhHandshake(envelope.senderId, payload.publicKeyJwk, payload.nickname);
        await this.flushUnsentMessages();
        return;

      case 'presence-announce':
        await this.completeEcdhHandshake(envelope.senderId, payload.publicKeyJwk, payload.nickname);
        if (payload.replyRequested) {
          await this.sendPresenceAnnounce(false);
        }
        await this.flushUnsentMessages();
        return;

      case 'peer-bye': {
        if (envelope.senderId !== this.partnerId) {
          return;
        }
        // Single-broker LWT can fire during brief Wi-Fi/NAT blips while the peer is still alive
        // on the other broker or live WebRTC P2P channel. Probe before tearing down the session.
        if (payload.reason === 'lwt') {
          if (this.isP2pAlive()) {
            void this.sendPresenceAnnounce(true);
            return;
          }
          if (this.lwtGraceTimer === null) {
            void this.sendPresenceAnnounce(true);
            this.lwtGraceTimer = window.setTimeout(() => {
              this.lwtGraceTimer = null;
              if (!this.destroyed && !this.isP2pAlive() && this.partnerId === envelope.senderId) {
                this.handlePartnerLeft(envelope.senderId);
              }
            }, 6000);
          }
          return;
        }
        this.handlePartnerLeft(envelope.senderId);
        return;
      }

      case 'chat-message':
        this.callbacks.onChatMessage(payload.message);
        return;

      case 'reaction':
        this.callbacks.onReaction(payload.messageId, payload.emoji, payload.senderName);
        return;

      case 'read-receipt':
        this.callbacks.onReadReceipt(payload.messageIds);
        return;

      case 'delete-message':
        this.callbacks.onDeleteMessage(payload.messageId);
        return;

      case 'typing':
        this.callbacks.onPartnerTyping(payload.isTyping);
        return;

      case 'rtc-signal':
        await this.handleRtcSignal(payload.description, payload.candidate);
        return;

      case 'call-intent':
        this.handleCallIntent(payload.action, payload.video, payload.callId);
        return;
    }
  }

  private ensurePeerConnection(): RTCPeerConnection {
    if (this.pc) {
      return this.pc;
    }

    const iceServers = this.networkMode === 'zero-stun' ? [] : DEFAULT_STUN_SERVERS;
    const pc = new RTCPeerConnection({ iceServers });
    this.pc = pc;
    this.pendingCandidates = [];

    const channel = pc.createDataChannel('duo-files', {
      ordered: true,
      negotiated: true,
      id: 0,
    });
    this.dataChannel = channel;
    this.fileChannel.attach(channel);

    channel.onopen = () => {
      if (this.partnerPresent) {
        this.callbacks.onPhaseChange('connected-p2p');
      }
    };

    channel.onclose = () => {
      if (this.partnerPresent && !this.destroyed) {
        this.callbacks.onPhaseChange('connected-relay');
      }
    };

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) {
        void this.sendInnerPayload(
          { kind: 'rtc-signal', candidate: candidate.toJSON() },
          { queueIfOffline: false, preferSessionKey: false }
        );
      }
    };

    pc.ontrack = (event) => {
      if (!this.remoteStream) {
        this.remoteStream = new MediaStream();
      }
      if (event.streams[0]) {
        for (const track of event.streams[0].getTracks()) {
          if (!this.remoteStream.getTracks().some((t) => t.id === track.id)) {
            this.remoteStream.addTrack(track);
          }
        }
      } else if (!this.remoteStream.getTracks().some((t) => t.id === event.track.id)) {
        this.remoteStream.addTrack(event.track);
      }
      this.callbacks.onRemoteStream(new MediaStream(this.remoteStream.getTracks()));
    };

    pc.onnegotiationneeded = () => {
      void this.negotiateOffer();
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        this.callbacks.onPhaseChange('connected-p2p');
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        if (this.partnerPresent && !this.destroyed) {
          this.callbacks.onPhaseChange('connected-relay');
        }
      }
    };

    return pc;
  }

  private async negotiateOffer(): Promise<void> {
    if (!this.pc || !this.partnerPresent || this.destroyed) {
      return;
    }
    try {
      this.makingOffer = true;
      await this.pc.setLocalDescription();
      if (this.pc.localDescription) {
        await this.sendInnerPayload(
          { kind: 'rtc-signal', description: this.pc.localDescription.toJSON() },
          { queueIfOffline: false, preferSessionKey: false }
        );
      }
    } catch {
      // Ignored during concurrent negotiation reset.
    } finally {
      this.makingOffer = false;
    }
  }

  private async handleRtcSignal(
    description?: RTCSessionDescriptionInit,
    candidate?: RTCIceCandidateInit
  ): Promise<void> {
    const pc = this.ensurePeerConnection();
    const polite = this.isPolite();

    try {
      if (description) {
        const readyForOffer =
          !this.makingOffer && (pc.signalingState === 'stable' || this.isSettingRemoteAnswerPending);
        const offerCollision = description.type === 'offer' && !readyForOffer;

        this.ignoreOffer = !polite && offerCollision;
        if (this.ignoreOffer) {
          return;
        }

        this.isSettingRemoteAnswerPending = description.type === 'answer';
        await pc.setRemoteDescription(description);
        this.isSettingRemoteAnswerPending = false;

        if (this.pendingCandidates.length > 0) {
          const queued = [...this.pendingCandidates];
          this.pendingCandidates = [];
          for (const c of queued) {
            await pc.addIceCandidate(c).catch(() => {});
          }
        }

        if (description.type === 'offer') {
          await pc.setLocalDescription();
          if (this.pc?.localDescription) {
            await this.sendInnerPayload(
              { kind: 'rtc-signal', description: this.pc.localDescription.toJSON() },
              { queueIfOffline: false, preferSessionKey: false }
            );
          }
        }
      } else if (candidate) {
        if (!pc.remoteDescription) {
          this.pendingCandidates.push(candidate);
          return;
        }
        try {
          await pc.addIceCandidate(candidate);
        } catch {
          if (!this.ignoreOffer) {
            // Suppress transient ICE errors from stale candidates.
          }
        }
      }
    } catch {
      this.isSettingRemoteAnswerPending = false;
    }
  }

  private async sendCallIntent(
    action: CallIntentAction,
    video: boolean,
    callId: string
  ): Promise<void> {
    await this.sendInnerPayload(
      { kind: 'call-intent', action, video, callId },
      { queueIfOffline: false, preferSessionKey: false }
    );
  }

  private handleCallIntent(action: CallIntentAction, video: boolean, callId: string): void {
    if (action === 'ring') {
      if (this.callState.status === 'incoming' && this.callState.callId === callId) {
        return;
      }
      if (this.callState.status !== 'idle') {
        void this.sendCallIntent('busy', video, callId);
        return;
      }
      this.updateCallState({
        status: 'incoming',
        callId,
        isVideo: video,
        isMuted: false,
        isCameraOff: !video,
        isScreenSharing: false,
        startedAt: null,
        error: null,
      });
      return;
    }

    if (action === 'accept' && this.callState.callId === callId) {
      this.clearRingRetryTimer();
      this.updateCallState({
        status: 'connected',
        startedAt: Date.now(),
        error: null,
      });
      return;
    }

    if ((action === 'reject' || action === 'busy' || action === 'hangup') && this.callState.callId === callId) {
      const errorMsg =
        action === 'reject'
          ? 'Đối phương đã từ chối cuộc gọi.'
          : action === 'busy'
            ? 'Đối phương đang bận.'
            : null;
      this.cleanupCallMedia();
      if (errorMsg) {
        this.callbacks.onError(errorMsg);
      }
    }
  }

  private async acquireAndAttachLocalMedia(video: boolean): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        'Thiết bị chặn Camera/Micro. Hãy cấp quyền Camera/Micro cho app Duo Sanctuary trong Cài đặt.'
      );
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: video
          ? { facingMode: this.facingMode, width: { ideal: 1280 }, height: { ideal: 720 } }
          : false,
      });
    } catch (err) {
      if (video) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
            video: false,
          });
          this.updateCallState({ isVideo: false, isCameraOff: true });
        } catch (audioErr) {
          if (
            audioErr instanceof DOMException &&
            (audioErr.name === 'NotFoundError' ||
              audioErr.name === 'NotReadableError' ||
              audioErr.name === 'OverconstrainedError')
          ) {
            stream = new MediaStream();
            this.updateCallState({ isVideo: false, isCameraOff: true, isMuted: true });
            this.callbacks.onError('Thiết bị không có Camera/Micro — đã vào chế độ chỉ nghe/xem.');
          } else {
            throw audioErr;
          }
        }
      } else if (
        err instanceof DOMException &&
        (err.name === 'NotFoundError' ||
          err.name === 'NotReadableError' ||
          err.name === 'OverconstrainedError')
      ) {
        stream = new MediaStream();
        this.updateCallState({ isVideo: false, isCameraOff: true, isMuted: true });
        this.callbacks.onError('Thiết bị không có Camera/Micro — đã vào chế độ chỉ nghe/xem.');
      } else {
        throw err;
      }
    }

    this.localStream = stream;
    this.activeAudioTrack = stream.getAudioTracks()[0] ?? null;
    this.activeCameraTrack = stream.getVideoTracks()[0] ?? null;
    this.callbacks.onLocalStream(stream);

    const pc = this.ensurePeerConnection();
    for (const track of stream.getTracks()) {
      const existingSender = pc.getSenders().find((s) => s.track?.kind === track.kind);
      if (existingSender) {
        await existingSender.replaceTrack(track);
      } else {
        pc.addTrack(track, stream);
      }
    }
  }

  private stopScreenShare(): void {
    if (!this.screenStream) {
      return;
    }
    for (const track of this.screenStream.getTracks()) {
      track.stop();
    }
    this.screenStream = null;
    if (this.pc) {
      const sender = this.pc.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) {
        void sender.replaceTrack(this.activeCameraTrack ?? null);
      }
    }
    this.updateCallState({
      isScreenSharing: false,
      isCameraOff: !this.activeCameraTrack,
    });
  }

  private cleanupCallMedia(): void {
    this.clearRingRetryTimer();
    this.stopScreenShare();
    if (this.pc) {
      for (const sender of this.pc.getSenders()) {
        if (sender.track) {
          sender.track.stop();
          try {
            this.pc.removeTrack(sender);
          } catch {
            // Ignore removeTrack race on closed PC.
          }
        }
      }
    }
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        track.stop();
      }
      this.localStream = null;
    }
    this.activeAudioTrack = null;
    this.activeCameraTrack = null;
    this.remoteStream = null;
    this.callbacks.onLocalStream(null);
    this.callbacks.onRemoteStream(null);
    this.updateCallState({ ...INITIAL_CALL_STATE });
  }

  private closePeerConnection(): void {
    this.fileChannel.detach();
    if (this.dataChannel) {
      this.dataChannel.onopen = null;
      this.dataChannel.onclose = null;
      this.dataChannel.close();
      this.dataChannel = null;
    }
    if (this.pc) {
      this.pc.onicecandidate = null;
      this.pc.ontrack = null;
      this.pc.onnegotiationneeded = null;
      this.pc.onconnectionstatechange = null;
      this.pc.close();
      this.pc = null;
    }
    this.pendingCandidates = [];
  }

  private updateCallState(patch: Partial<CallState>): void {
    this.callState = { ...this.callState, ...patch };
    this.callbacks.onCallStateChange({ ...this.callState });
  }

  private formatMediaError(err: unknown): string {
    if (err instanceof DOMException) {
      if (err.name === 'NotAllowedError') {
        return 'Bạn chưa cấp quyền Camera/Micro trong trình duyệt hoặc cài đặt điện thoại.';
      }
      if (err.name === 'NotFoundError') {
        return 'Không tìm thấy thiết bị Camera hoặc Micro trên máy này.';
      }
    }
    return err instanceof Error ? err.message : 'Không thể khởi tạo cuộc gọi.';
  }
}
