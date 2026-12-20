import {
  type EncryptedEnvelope,
  type ServerSignalFrame,
  isClientSignalFrame,
} from '../src/shared/protocol.js';

export const MAX_PEERS_PER_ROOM = 2;
export const MAX_QUEUED_ENVELOPES = 120;
export const MAX_QUEUED_BYTES = 24 * 1024 * 1024;
export const QUEUE_TTL_MS = 24 * 60 * 60 * 1000;

export interface SignalSocket {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

const WS_OPEN = 1;

interface QueuedItem {
  envelope: EncryptedEnvelope;
  byteSize: number;
  queuedAt: number;
}

interface RoomRecord {
  peers: Map<string, SignalSocket>;
  queue: QueuedItem[];
  queuedBytes: number;
}

interface SocketMeta {
  roomHash: string;
  peerId: string;
}

function sendFrame(socket: SignalSocket, frame: ServerSignalFrame): void {
  if (socket.readyState === WS_OPEN) {
    try {
      socket.send(JSON.stringify(frame));
    } catch {
      // Ignore send failure on half-closed socket; close handler cleans up.
    }
  }
}

export class RoomManager {
  private readonly rooms = new Map<string, RoomRecord>();
  private readonly socketMeta = new WeakMap<SignalSocket, SocketMeta>();

  public handleRawMessage(socket: SignalSocket, raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }

    if (!isClientSignalFrame(parsed)) {
      return;
    }

    switch (parsed.type) {
      case 'ping':
        sendFrame(socket, { type: 'pong' });
        return;
      case 'join':
        this.joinRoom(socket, parsed.roomHash.toLowerCase(), parsed.peerId);
        return;
      case 'encrypted-envelope':
        this.relayEnvelope(socket, parsed.envelope);
        return;
      case 'ack-envelope':
        this.acknowledgeEnvelopes(socket, parsed.ids);
        return;
    }
  }

  public handleDisconnect(socket: SignalSocket): void {
    const meta = this.socketMeta.get(socket);
    if (!meta) {
      return;
    }
    this.socketMeta.delete(socket);

    const room = this.rooms.get(meta.roomHash);
    if (!room) {
      return;
    }

    const currentSocket = room.peers.get(meta.peerId);
    if (currentSocket !== socket) {
      return;
    }

    room.peers.delete(meta.peerId);
    for (const peerSocket of room.peers.values()) {
      sendFrame(peerSocket, { type: 'peer-left', peerId: meta.peerId });
    }

    this.pruneExpired(room);
    if (room.peers.size === 0 && room.queue.length === 0) {
      this.rooms.delete(meta.roomHash);
    }
  }

  public getStats(): { activeRooms: number; connectedPeers: number; queuedEnvelopes: number } {
    let connectedPeers = 0;
    let queuedEnvelopes = 0;
    for (const room of this.rooms.values()) {
      this.pruneExpired(room);
      connectedPeers += room.peers.size;
      queuedEnvelopes += room.queue.length;
    }
    return {
      activeRooms: this.rooms.size,
      connectedPeers,
      queuedEnvelopes,
    };
  }

  public clearAll(): void {
    for (const room of this.rooms.values()) {
      for (const socket of room.peers.values()) {
        try {
          socket.close(1001, 'Server shutting down');
        } catch {
          // Ignore close errors during shutdown.
        }
      }
      room.peers.clear();
      room.queue.length = 0;
      room.queuedBytes = 0;
    }
    this.rooms.clear();
  }

  private joinRoom(socket: SignalSocket, roomHash: string, peerId: string): void {
    const existingMeta = this.socketMeta.get(socket);
    if (existingMeta && (existingMeta.roomHash !== roomHash || existingMeta.peerId !== peerId)) {
      this.handleDisconnect(socket);
    }

    let room = this.rooms.get(roomHash);
    if (!room) {
      room = {
        peers: new Map<string, SignalSocket>(),
        queue: [],
        queuedBytes: 0,
      };
      this.rooms.set(roomHash, room);
    }

    this.pruneExpired(room);

    const existingSamePeer = room.peers.get(peerId);
    if (existingSamePeer && existingSamePeer !== socket) {
      this.socketMeta.delete(existingSamePeer);
      room.peers.delete(peerId);
      try {
        existingSamePeer.close(4000, 'Replaced by newer session');
      } catch {
        // Ignore stale socket close errors.
      }
    }

    if (!room.peers.has(peerId) && room.peers.size >= MAX_PEERS_PER_ROOM) {
      sendFrame(socket, { type: 'room-full' });
      try {
        socket.close(4003, 'Room full');
      } catch {
        // Ignore close error.
      }
      return;
    }

    room.peers.set(peerId, socket);
    this.socketMeta.set(socket, { roomHash, peerId });

    const otherPeerIds: string[] = [];
    for (const [id, peerSocket] of room.peers.entries()) {
      if (id !== peerId) {
        otherPeerIds.push(id);
        sendFrame(peerSocket, { type: 'peer-joined', peerId });
      }
    }

    const queuedForPeer = room.queue
      .filter((item) => item.envelope.senderId !== peerId)
      .map((item) => item.envelope);

    sendFrame(socket, {
      type: 'room-state',
      peerIds: otherPeerIds,
      queuedEnvelopes: queuedForPeer,
    });
  }

  private relayEnvelope(socket: SignalSocket, envelope: EncryptedEnvelope): void {
    const meta = this.socketMeta.get(socket);
    if (!meta) {
      return;
    }
    const room = this.rooms.get(meta.roomHash);
    if (!room) {
      return;
    }

    // Always stamp senderId from the authenticated socket session to prevent spoofing.
    const verifiedEnvelope: EncryptedEnvelope = {
      ...envelope,
      senderId: meta.peerId,
    };

    let delivered = false;
    for (const [otherPeerId, otherSocket] of room.peers.entries()) {
      if (otherPeerId !== meta.peerId && otherSocket.readyState === WS_OPEN) {
        sendFrame(otherSocket, { type: 'encrypted-envelope', envelope: verifiedEnvelope });
        delivered = true;
      }
    }

    if (!delivered && verifiedEnvelope.queueIfOffline) {
      this.enqueueOffline(room, verifiedEnvelope);
    }
  }

  private enqueueOffline(room: RoomRecord, envelope: EncryptedEnvelope): void {
    this.pruneExpired(room);
    const byteSize = Buffer.byteLength(envelope.ciphertext, 'utf8') + Buffer.byteLength(envelope.iv, 'utf8') + 256;
    if (byteSize > MAX_QUEUED_BYTES) {
      return;
    }

    // Deduplicate by envelope ID if client retries.
    const existingIndex = room.queue.findIndex((item) => item.envelope.id === envelope.id);
    if (existingIndex !== -1) {
      return;
    }

    while (
      room.queue.length >= MAX_QUEUED_ENVELOPES ||
      room.queuedBytes + byteSize > MAX_QUEUED_BYTES
    ) {
      const removed = room.queue.shift();
      if (!removed) {
        break;
      }
      room.queuedBytes = Math.max(0, room.queuedBytes - removed.byteSize);
    }

    room.queue.push({
      envelope,
      byteSize,
      queuedAt: Date.now(),
    });
    room.queuedBytes += byteSize;
  }

  private acknowledgeEnvelopes(socket: SignalSocket, ids: string[]): void {
    const meta = this.socketMeta.get(socket);
    if (!meta || ids.length === 0) {
      return;
    }
    const room = this.rooms.get(meta.roomHash);
    if (!room) {
      return;
    }

    const ackSet = new Set(ids);
    let bytesFreed = 0;
    const remaining: QueuedItem[] = [];
    for (const item of room.queue) {
      if (item.envelope.senderId !== meta.peerId && ackSet.has(item.envelope.id)) {
        bytesFreed += item.byteSize;
      } else {
        remaining.push(item);
      }
    }
    room.queue = remaining;
    room.queuedBytes = Math.max(0, room.queuedBytes - bytesFreed);
  }

  private pruneExpired(room: RoomRecord): void {
    const cutoff = Date.now() - QUEUE_TTL_MS;
    let bytesFreed = 0;
    const valid: QueuedItem[] = [];
    for (const item of room.queue) {
      if (item.queuedAt >= cutoff) {
        valid.push(item);
      } else {
        bytesFreed += item.byteSize;
      }
    }
    room.queue = valid;
    room.queuedBytes = Math.max(0, room.queuedBytes - bytesFreed);
  }
}
