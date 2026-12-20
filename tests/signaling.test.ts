import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createSignalingServers, type SignalingServersHandle } from '../server/index.js';
import type { ClientSignalFrame, ServerSignalFrame } from '../src/shared/protocol.js';

function createRoomHash(fill: string): string {
  return fill.repeat(64).slice(0, 64);
}

class TestPeer {
  public readonly ws: WebSocket;
  private readonly inbox: ServerSignalFrame[] = [];
  private readonly waiters: Array<(frame: ServerSignalFrame) => void> = [];
  private closeCodePromise: Promise<number>;

  public constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on('message', (data) => {
      const frame = JSON.parse(data.toString('utf8')) as ServerSignalFrame;
      const waiter = this.waiters.shift();
      if (waiter) {
        waiter(frame);
      } else {
        this.inbox.push(frame);
      }
    });
    this.closeCodePromise = new Promise((resolve) => {
      this.ws.on('close', (code) => resolve(code));
    });
  }

  public async waitOpen(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', (err) => reject(err));
    });
  }

  public send(frame: ClientSignalFrame): void {
    this.ws.send(JSON.stringify(frame));
  }

  public async nextFrame(timeoutMs = 3000): Promise<ServerSignalFrame> {
    const queued = this.inbox.shift();
    if (queued) {
      return queued;
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for WS frame')), timeoutMs);
      this.waiters.push((frame) => {
        clearTimeout(timer);
        resolve(frame);
      });
    });
  }

  public async waitCloseCode(): Promise<number> {
    return this.closeCodePromise;
  }

  public close(): void {
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.close();
    }
  }
}

describe('Zero-Knowledge Blind Signaling Server', () => {
  let handle: SignalingServersHandle | null = null;

  afterEach(async () => {
    if (handle) {
      await handle.close();
      handle = null;
    }
  });

  it('locks room strictly to 2 peers and rejects any 3rd connection with room-full', async () => {
    handle = await createSignalingServers({ httpPort: 0, enableHttps: false, host: '127.0.0.1' });
    const url = `ws://127.0.0.1:${handle.httpPort}/ws`;
    const roomHash = createRoomHash('a');

    const alice = new TestPeer(url);
    const bob = new TestPeer(url);
    const intruder = new TestPeer(url);

    await Promise.all([alice.waitOpen(), bob.waitOpen(), intruder.waitOpen()]);

    alice.send({ type: 'join', roomHash, peerId: 'peer-alice-0001' });
    const aliceState = await alice.nextFrame();
    expect(aliceState).toEqual({ type: 'room-state', peerIds: [], queuedEnvelopes: [] });

    bob.send({ type: 'join', roomHash, peerId: 'peer-bob-0002' });
    const bobState = await bob.nextFrame();
    expect(bobState).toEqual({
      type: 'room-state',
      peerIds: ['peer-alice-0001'],
      queuedEnvelopes: [],
    });
    const aliceJoined = await alice.nextFrame();
    expect(aliceJoined).toEqual({ type: 'peer-joined', peerId: 'peer-bob-0002' });

    intruder.send({ type: 'join', roomHash, peerId: 'peer-eve-0003' });
    const intruderReply = await intruder.nextFrame();
    expect(intruderReply).toEqual({ type: 'room-full' });
    expect(await intruder.waitCloseCode()).toBe(4003);

    alice.close();
    bob.close();
  });

  it('queues offline encrypted envelopes in RAM and purges them immediately on ack-envelope', async () => {
    handle = await createSignalingServers({ httpPort: 0, enableHttps: false, host: '127.0.0.1' });
    const url = `ws://127.0.0.1:${handle.httpPort}/ws`;
    const roomHash = createRoomHash('b');

    const alice = new TestPeer(url);
    await alice.waitOpen();
    alice.send({ type: 'join', roomHash, peerId: 'peer-alice-offline' });
    await alice.nextFrame(); // room-state

    alice.send({
      type: 'encrypted-envelope',
      envelope: {
        id: 'env-offline-001',
        senderId: 'spoofed-id', // Server must overwrite senderId with socket's peerId.
        iv: 'AAAAAAAAAAAAAAAA',
        ciphertext: 'ZW5jcnlwdGVkLWNpcGhlcnRleHQ=',
        keyMode: 'master',
        timestamp: Date.now(),
        queueIfOffline: true,
      },
    });

    // Wait briefly for server to enqueue.
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(handle.roomManager.getStats().queuedEnvelopes).toBe(1);

    const bob = new TestPeer(url);
    await bob.waitOpen();
    bob.send({ type: 'join', roomHash, peerId: 'peer-bob-online' });
    const bobState = await bob.nextFrame();

    expect(bobState.type).toBe('room-state');
    if (bobState.type === 'room-state') {
      expect(bobState.queuedEnvelopes).toHaveLength(1);
      expect(bobState.queuedEnvelopes[0].id).toBe('env-offline-001');
      expect(bobState.queuedEnvelopes[0].senderId).toBe('peer-alice-offline');
    }

    bob.send({ type: 'ack-envelope', ids: ['env-offline-001'] });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(handle.roomManager.getStats().queuedEnvelopes).toBe(0);

    alice.close();
    bob.close();
  });
});
