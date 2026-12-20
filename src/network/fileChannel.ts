import {
  createRandomId,
  decryptBinaryChunk,
  decryptPayload,
  encryptBinaryChunk,
  encryptPayload,
  sha256Hex,
  toArrayBuffer,
} from '../crypto/e2ee';
import type { EncryptedEnvelope, FileControlMessage, ReplyReference } from '../shared/protocol';
import type { FileTransferProgress } from './types';

export const FILE_CHUNK_SIZE = 65_536; // 64 KB
export const LOW_WATER_MARK = 512 * 1024; // 512 KB
const MAX_BUFFERED_AMOUNT = 2 * 1024 * 1024; // 2 MB

const PACKET_TYPE_CONTROL = 0x01;
const PACKET_TYPE_CHUNK = 0x02;
const PACKET_TYPE_ENVELOPE = 0x03;
const KEY_MODE_MASTER = 0x00;
const KEY_MODE_SESSION = 0x01;
const TRANSFER_ID_BYTES = 36;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface FileChannelCallbacks {
  getKeys: () => { masterKey: CryptoKey; sessionKey: CryptoKey | null };
  onProgress: (progress: FileTransferProgress) => void;
  onOfferReceived: (offer: Extract<FileControlMessage, { kind: 'file-offer' }>) => void;
  onFileCompleted: (
    transferId: string,
    objectUrl: string,
    sha256: string,
    verified: boolean
  ) => void;
  onFileCancelled: (transferId: string) => void;
  onEnvelopeReceived?: (envelope: EncryptedEnvelope) => void;
}

interface IncomingTransferState {
  offer: Extract<FileControlMessage, { kind: 'file-offer' }>;
  chunks: Array<ArrayBuffer | null>;
  bytesReceived: number;
  receivedCount: number;
  startedAt: number;
  cancelled: boolean;
  expectedSha256?: string;
  finalized: boolean;
}

interface OutgoingTransferState {
  transferId: string;
  cancelled: boolean;
}

export class EncryptedFileChannel {
  private channel: RTCDataChannel | null = null;
  private readonly callbacks: FileChannelCallbacks;
  private readonly incoming = new Map<string, IncomingTransferState>();
  private readonly outgoing = new Map<string, OutgoingTransferState>();
  private readonly createdUrls = new Set<string>();
  private readonly sendQueue: Promise<void>[] = [];

  public constructor(callbacks: FileChannelCallbacks) {
    this.callbacks = callbacks;
  }

  public attach(channel: RTCDataChannel): void {
    this.detach();
    this.channel = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = LOW_WATER_MARK;
    channel.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        void this.handleBinaryPacket(event.data);
      } else if (event.data instanceof Blob) {
        void event.data.arrayBuffer().then((buf) => this.handleBinaryPacket(buf));
      }
    };
  }

  public detach(): void {
    if (this.channel) {
      this.channel.onmessage = null;
      this.channel = null;
    }
    this.sendQueue.length = 0;
  }

  public isOpen(): boolean {
    return this.channel !== null && this.channel.readyState === 'open';
  }

  public sendEnvelope(envelope: EncryptedEnvelope): boolean {
    if (!this.channel || !this.isOpen()) {
      return false;
    }
    try {
      const jsonBytes = encoder.encode(JSON.stringify(envelope));
      if (jsonBytes.byteLength > 240 * 1024) {
        return false;
      }
      const packet = new Uint8Array(new ArrayBuffer(2 + jsonBytes.byteLength));
      packet[0] = PACKET_TYPE_ENVELOPE;
      packet[1] = KEY_MODE_MASTER;
      packet.set(jsonBytes, 2);
      this.channel.send(packet.buffer);
      return true;
    } catch {
      return false;
    }
  }

  public cancelTransfer(transferId: string, notifyPeer = true): void {
    const out = this.outgoing.get(transferId);
    if (out) {
      out.cancelled = true;
      this.outgoing.delete(transferId);
    }

    const inc = this.incoming.get(transferId);
    if (inc) {
      inc.cancelled = true;
      this.incoming.delete(transferId);
    }

    if (notifyPeer && this.isOpen()) {
      void this.sendControl({ kind: 'file-cancel', transferId });
    }
    this.callbacks.onFileCancelled(transferId);
  }

  public async sendFile(
    file: File,
    senderId: string,
    senderName: string,
    options: { expiresAt?: number; replyTo?: ReplyReference; transferId?: string } = {}
  ): Promise<string> {
    if (!this.isOpen() || !this.channel) {
      throw new Error('Kênh P2P DataChannel chưa mở.');
    }

    const transferId = options.transferId ?? createRandomId();
    const state: OutgoingTransferState = { transferId, cancelled: false };
    this.outgoing.set(transferId, state);

    const totalChunks = Math.max(1, Math.ceil(file.size / FILE_CHUNK_SIZE));
    const mimeType = file.type || 'application/octet-stream';

    const localUrl = URL.createObjectURL(file);
    this.createdUrls.add(localUrl);

    const offer: Extract<FileControlMessage, { kind: 'file-offer' }> = {
      kind: 'file-offer',
      transferId,
      name: file.name,
      size: file.size,
      mimeType,
      totalChunks,
      chunkSize: FILE_CHUNK_SIZE,
      timestamp: Date.now(),
      senderId,
      senderName,
      expiresAt: options.expiresAt,
      replyTo: options.replyTo,
    };

    const startedAt = performance.now();
    this.callbacks.onProgress({
      transferId,
      name: file.name,
      size: file.size,
      mimeType,
      direction: 'send',
      bytesTransferred: 0,
      speedBps: 0,
      status: 'transferring',
      objectUrl: localUrl,
    });

    await this.sendControl(offer);

    try {
      let bytesSent = 0;
      const hashParts: Uint8Array[] = [];
      let computeHash = file.size <= 250 * 1024 * 1024; // Avoid double-buffering >250MB in browser RAM.

      for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
        if (state.cancelled) {
          throw new Error('cancelled');
        }
        if (!this.isOpen() || !this.channel) {
          throw new Error('Kết nối P2P bị gián đoạn giữa chừng.');
        }

        const start = chunkIndex * FILE_CHUNK_SIZE;
        const end = Math.min(file.size, start + FILE_CHUNK_SIZE);
        const plainBuffer = await file.slice(start, end).arrayBuffer();

        if (computeHash) {
          hashParts.push(new Uint8Array(plainBuffer));
        }

        const { key, keyModeByte } = this.pickActiveKey();
        const encryptedChunk = await encryptBinaryChunk(key, plainBuffer, transferId, chunkIndex);
        const packet = this.wrapChunkPacket(transferId, keyModeByte, encryptedChunk);

        await this.waitForBufferSlot(this.channel);
        if (state.cancelled) {
          throw new Error('cancelled');
        }
        this.channel.send(packet);

        bytesSent += plainBuffer.byteLength;
        const elapsedSec = Math.max(0.001, (performance.now() - startedAt) / 1000);
        this.callbacks.onProgress({
          transferId,
          name: file.name,
          size: file.size,
          mimeType,
          direction: 'send',
          bytesTransferred: bytesSent,
          speedBps: bytesSent / elapsedSec,
          status: 'transferring',
          objectUrl: localUrl,
        });
      }

      let fullSha256 = 'streamed-large-file';
      if (computeHash) {
        const merged = this.mergeByteArrays(hashParts, file.size);
        fullSha256 = await sha256Hex(merged);
      }

      await this.sendControl({
        kind: 'file-complete',
        transferId,
        sha256: fullSha256,
      });

      this.outgoing.delete(transferId);
      const elapsedSec = Math.max(0.001, (performance.now() - startedAt) / 1000);
      this.callbacks.onProgress({
        transferId,
        name: file.name,
        size: file.size,
        mimeType,
        direction: 'send',
        bytesTransferred: file.size,
        speedBps: file.size / elapsedSec,
        status: 'completed',
        sha256: fullSha256,
        verified: true,
        objectUrl: localUrl,
      });
      this.callbacks.onFileCompleted(transferId, localUrl, fullSha256, true);
      return transferId;
    } catch (err) {
      this.outgoing.delete(transferId);
      if (err instanceof Error && err.message === 'cancelled') {
        this.callbacks.onProgress({
          transferId,
          name: file.name,
          size: file.size,
          mimeType,
          direction: 'send',
          bytesTransferred: 0,
          speedBps: 0,
          status: 'cancelled',
          objectUrl: localUrl,
        });
      } else {
        this.callbacks.onProgress({
          transferId,
          name: file.name,
          size: file.size,
          mimeType,
          direction: 'send',
          bytesTransferred: 0,
          speedBps: 0,
          status: 'error',
          error: err instanceof Error ? err.message : 'Lỗi truyền file P2P',
          objectUrl: localUrl,
        });
      }
      throw err;
    }
  }

  public revokeAllUrls(): void {
    for (const url of this.createdUrls) {
      URL.revokeObjectURL(url);
    }
    this.createdUrls.clear();
  }

  public destroy(): void {
    for (const id of Array.from(this.outgoing.keys())) {
      this.cancelTransfer(id, false);
    }
    this.incoming.clear();
    this.detach();
    this.revokeAllUrls();
  }

  private pickActiveKey(): { key: CryptoKey; keyModeByte: number } {
    const { masterKey, sessionKey } = this.callbacks.getKeys();
    if (sessionKey) {
      return { key: sessionKey, keyModeByte: KEY_MODE_SESSION };
    }
    return { key: masterKey, keyModeByte: KEY_MODE_MASTER };
  }

  private resolveKey(keyModeByte: number): CryptoKey {
    const { masterKey, sessionKey } = this.callbacks.getKeys();
    if (keyModeByte === KEY_MODE_SESSION && sessionKey) {
      return sessionKey;
    }
    return masterKey;
  }

  private async sendControl(message: FileControlMessage): Promise<void> {
    if (!this.channel || !this.isOpen()) {
      return;
    }
    const { key, keyModeByte } = this.pickActiveKey();
    const encrypted = await encryptPayload(key, message);
    const jsonBytes = encoder.encode(JSON.stringify(encrypted));
    const packet = new Uint8Array(new ArrayBuffer(2 + jsonBytes.byteLength));
    packet[0] = PACKET_TYPE_CONTROL;
    packet[1] = keyModeByte;
    packet.set(jsonBytes, 2);
    await this.waitForBufferSlot(this.channel);
    this.channel.send(packet.buffer);
  }

  private wrapChunkPacket(
    transferId: string,
    keyModeByte: number,
    encryptedChunk: ArrayBuffer
  ): ArrayBuffer {
    const idBytes = encoder.encode(transferId);
    const packet = new Uint8Array(
      new ArrayBuffer(2 + TRANSFER_ID_BYTES + encryptedChunk.byteLength)
    );
    packet[0] = PACKET_TYPE_CHUNK;
    packet[1] = keyModeByte;
    packet.set(idBytes.subarray(0, TRANSFER_ID_BYTES), 2);
    packet.set(new Uint8Array(encryptedChunk), 2 + TRANSFER_ID_BYTES);
    return packet.buffer;
  }

  private waitForBufferSlot(channel: RTCDataChannel): Promise<void> {
    if (channel.bufferedAmount < MAX_BUFFERED_AMOUNT) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const onLow = () => {
        cleanup();
        resolve();
      };
      const onClose = () => {
        cleanup();
        reject(new Error('Kênh P2P đã đóng'));
      };
      const cleanup = () => {
        channel.removeEventListener('bufferedamountlow', onLow);
        channel.removeEventListener('close', onClose);
      };
      channel.addEventListener('bufferedamountlow', onLow);
      channel.addEventListener('close', onClose);
    });
  }

  private async handleBinaryPacket(packet: ArrayBuffer): Promise<void> {
    if (packet.byteLength < 3) {
      return;
    }
    const bytes = new Uint8Array(packet);
    const packetType = bytes[0];
    const keyModeByte = bytes[1];
    const key = this.resolveKey(keyModeByte);

    if (packetType === PACKET_TYPE_ENVELOPE) {
      try {
        const envelopeJson = decoder.decode(bytes.subarray(2));
        const envelope = JSON.parse(envelopeJson) as EncryptedEnvelope;
        if (
          envelope &&
          typeof envelope.id === 'string' &&
          typeof envelope.senderId === 'string' &&
          typeof envelope.iv === 'string' &&
          typeof envelope.ciphertext === 'string'
        ) {
          this.callbacks.onEnvelopeReceived?.(envelope);
        }
      } catch {
        // Ignore malformed relayed envelope on DataChannel.
      }
      return;
    }

    if (packetType === PACKET_TYPE_CONTROL) {
      try {
        const envelopeJson = decoder.decode(bytes.subarray(2));
        const encrypted = JSON.parse(envelopeJson) as { iv: string; ciphertext: string };
        const control = await decryptPayload<FileControlMessage>(
          key,
          encrypted.iv,
          encrypted.ciphertext
        );
        this.handleControlMessage(control);
      } catch {
        // Drop tampered or undecryptable control frames.
      }
      return;
    }

    if (packetType === PACKET_TYPE_CHUNK) {
      if (packet.byteLength <= 2 + TRANSFER_ID_BYTES) {
        return;
      }
      const transferId = decoder.decode(bytes.subarray(2, 2 + TRANSFER_ID_BYTES));
      const state = this.incoming.get(transferId);
      if (!state || state.cancelled) {
        return;
      }

      try {
        const encryptedChunk = toArrayBuffer(bytes.subarray(2 + TRANSFER_ID_BYTES));
        const { chunkIndex, data } = await decryptBinaryChunk(key, encryptedChunk, transferId);
        if (chunkIndex < 0 || chunkIndex >= state.offer.totalChunks) {
          return;
        }
        if (state.chunks[chunkIndex] === null) {
          state.chunks[chunkIndex] = data;
          state.bytesReceived += data.byteLength;
          state.receivedCount += 1;
        }

        const elapsedSec = Math.max(0.001, (performance.now() - state.startedAt) / 1000);
        this.callbacks.onProgress({
          transferId,
          name: state.offer.name,
          size: state.offer.size,
          mimeType: state.offer.mimeType,
          direction: 'receive',
          bytesTransferred: state.bytesReceived,
          speedBps: state.bytesReceived / elapsedSec,
          status: 'transferring',
        });

        await this.tryFinalizeIncoming(state);
      } catch {
        // Tampered chunk fails AES-GCM + AAD verification and is discarded.
      }
    }
  }

  private handleControlMessage(control: FileControlMessage): void {
    if (control.kind === 'file-offer') {
      const state: IncomingTransferState = {
        offer: control,
        chunks: new Array<ArrayBuffer | null>(control.totalChunks).fill(null),
        bytesReceived: 0,
        receivedCount: 0,
        startedAt: performance.now(),
        cancelled: false,
        finalized: false,
      };
      this.incoming.set(control.transferId, state);
      this.callbacks.onOfferReceived(control);
      this.callbacks.onProgress({
        transferId: control.transferId,
        name: control.name,
        size: control.size,
        mimeType: control.mimeType,
        direction: 'receive',
        bytesTransferred: 0,
        speedBps: 0,
        status: 'transferring',
      });
      return;
    }

    if (control.kind === 'file-complete') {
      const state = this.incoming.get(control.transferId);
      if (!state) {
        return;
      }
      state.expectedSha256 = control.sha256;
      void this.tryFinalizeIncoming(state);
      return;
    }

    if (control.kind === 'file-cancel') {
      this.cancelTransfer(control.transferId, false);
    }
  }

  private async tryFinalizeIncoming(state: IncomingTransferState): Promise<void> {
    if (state.finalized || state.cancelled) {
      return;
    }
    if (state.receivedCount < state.offer.totalChunks || state.expectedSha256 === undefined) {
      return;
    }

    state.finalized = true;
    const parts: BlobPart[] = [];
    for (const chunk of state.chunks) {
      if (chunk !== null) {
        parts.push(chunk);
      }
    }

    const blob = new Blob(parts, { type: state.offer.mimeType });
    let actualSha = state.expectedSha256;
    let verified = true;

    if (state.expectedSha256 !== 'streamed-large-file' && state.offer.size <= 250 * 1024 * 1024) {
      const fullBuffer = await blob.arrayBuffer();
      actualSha = await sha256Hex(fullBuffer);
      verified = actualSha === state.expectedSha256;
    }

    const objectUrl = URL.createObjectURL(blob);
    this.createdUrls.add(objectUrl);

    const elapsedSec = Math.max(0.001, (performance.now() - state.startedAt) / 1000);
    this.incoming.delete(state.offer.transferId);

    this.callbacks.onProgress({
      transferId: state.offer.transferId,
      name: state.offer.name,
      size: state.offer.size,
      mimeType: state.offer.mimeType,
      direction: 'receive',
      bytesTransferred: state.offer.size,
      speedBps: state.offer.size / elapsedSec,
      status: verified ? 'completed' : 'error',
      sha256: actualSha,
      verified,
      objectUrl,
      error: verified ? undefined : 'Cảnh báo: Mã băm SHA-256 không khớp!',
    });

    this.callbacks.onFileCompleted(state.offer.transferId, objectUrl, actualSha, verified);
  }

  private mergeByteArrays(parts: Uint8Array[], totalSize: number): ArrayBuffer {
    const out = new Uint8Array(new ArrayBuffer(totalSize));
    let offset = 0;
    for (const part of parts) {
      out.set(part, offset);
      offset += part.byteLength;
    }
    return out.buffer;
  }
}
