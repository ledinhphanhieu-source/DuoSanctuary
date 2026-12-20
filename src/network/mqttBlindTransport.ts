import type { EncryptedEnvelope } from '../shared/protocol';
import {
  MqttStreamParser,
  encodeConnectPacket,
  encodeDisconnectPacket,
  encodePingReqPacket,
  encodePublishPacket,
  encodeSubscribePacket,
} from './mqttCodec';

export const DEFAULT_MQTT_BROKERS: readonly string[] = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8881/mqtt',
];

const CONNECT_TIMEOUT_MS = 6_000;
const PING_INTERVAL_MS = 20_000;
const KEEP_ALIVE_SEC = 45;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface MqttBlindTransportOptions {
  roomHash: string;
  peerId: string;
  buildLastWillEnvelope: () => Promise<EncryptedEnvelope>;
  onReady: () => void;
  onEnvelope: (envelope: EncryptedEnvelope) => void;
  onDisconnected: () => void;
  brokers?: readonly string[];
}

export class MqttBlindTransport {
  private readonly topic: string;
  private readonly peerId: string;
  private readonly brokers: readonly string[];
  private readonly options: MqttBlindTransportOptions;
  private readonly parser = new MqttStreamParser();

  private ws: WebSocket | null = null;
  private brokerIndex = 0;
  private packetIdCounter = 1;
  private ready = false;
  private destroyed = false;
  private pingTimer: number | null = null;
  private connectTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private lastWillPayload: Uint8Array | null = null;
  private reconnectAttempts = 0;

  public constructor(options: MqttBlindTransportOptions) {
    this.options = options;
    this.topic = `duo-sanctuary/v2/${options.roomHash}`;
    this.peerId = options.peerId;
    this.brokers = options.brokers ?? DEFAULT_MQTT_BROKERS;
  }

  public async start(): Promise<void> {
    if (this.destroyed) {
      return;
    }
    try {
      const willEnv = await this.options.buildLastWillEnvelope();
      this.lastWillPayload = encoder.encode(JSON.stringify(willEnv));
    } catch {
      this.lastWillPayload = null;
    }
    this.connectNext();
  }

  public isReady(): boolean {
    return this.ready && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  public publishEnvelope(envelope: EncryptedEnvelope): boolean {
    if (!this.isReady() || !this.ws) {
      return false;
    }
    const payload = encoder.encode(JSON.stringify(envelope));
    const packet = encodePublishPacket(this.topic, payload);
    try {
      this.ws.send(packet);
      return true;
    } catch {
      return false;
    }
  }

  public destroy(byeEnvelope?: EncryptedEnvelope | null): void {
    this.destroyed = true;
    const wasReady = this.isReady();
    this.ready = false;
    this.clearTimers();
    if (this.ws) {
      if (this.ws.readyState === WebSocket.OPEN) {
        if (wasReady && byeEnvelope) {
          try {
            const payload = encoder.encode(JSON.stringify(byeEnvelope));
            this.ws.send(encodePublishPacket(this.topic, payload));
          } catch {
            // Ignore final bye send error.
          }
        }
        try {
          this.ws.send(encodeDisconnectPacket());
        } catch {
          // Ignore disconnect send error.
        }
      }
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      try {
        this.ws.close(1000, 'Closed');
      } catch {
        // Ignore close error.
      }
      this.ws = null;
    }
    this.parser.reset();
  }

  private clearTimers(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.connectTimer !== null) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private connectNext(): void {
    if (this.destroyed) {
      return;
    }
    this.clearTimers();
    this.parser.reset();
    this.ready = false;

    const url = this.brokers[this.brokerIndex % this.brokers.length];
    let socket: WebSocket;
    try {
      socket = new WebSocket(url, 'mqtt');
    } catch {
      this.scheduleReconnect(true);
      return;
    }
    socket.binaryType = 'arraybuffer';
    this.ws = socket;

    this.connectTimer = window.setTimeout(() => {
      if (!this.ready && this.ws === socket) {
        try {
          socket.close();
        } catch {
          // Trigger failover.
        }
      }
    }, CONNECT_TIMEOUT_MS);

    socket.onopen = () => {
      if (this.destroyed || this.ws !== socket) {
        return;
      }
      const clientId = `ds-${this.peerId.slice(0, 12)}-${Math.floor(Math.random() * 9999)}`;
      const connectPkt = encodeConnectPacket({
        clientId,
        keepAliveSec: KEEP_ALIVE_SEC,
        willTopic: this.lastWillPayload ? this.topic : undefined,
        willPayload: this.lastWillPayload ?? undefined,
      });
      socket.send(connectPkt);
    };

    socket.onmessage = (event) => {
      if (this.destroyed || this.ws !== socket || !(event.data instanceof ArrayBuffer)) {
        return;
      }
      let packets;
      try {
        packets = this.parser.push(event.data);
      } catch {
        socket.close();
        return;
      }

      for (const pkt of packets) {
        if (pkt.type === 'connack') {
          if (pkt.returnCode !== 0) {
            socket.close();
            return;
          }
          const subId = this.packetIdCounter++;
          if (this.packetIdCounter > 65000) this.packetIdCounter = 1;
          socket.send(encodeSubscribePacket(subId, this.topic));
        } else if (pkt.type === 'suback') {
          if (this.connectTimer !== null) {
            window.clearTimeout(this.connectTimer);
            this.connectTimer = null;
          }
          this.ready = true;
          this.reconnectAttempts = 0;
          this.startPingLoop(socket);
          this.options.onReady();
        } else if (pkt.type === 'publish' && pkt.topic === this.topic) {
          this.handlePublishedPayload(pkt.payload);
        }
      }
    };

    socket.onclose = () => {
      if (this.destroyed || this.ws !== socket) {
        return;
      }
      this.ws = null;
      const wasReady = this.ready;
      this.ready = false;
      this.clearTimers();
      this.options.onDisconnected();
      this.scheduleReconnect(!wasReady);
    };

    socket.onerror = () => {
      // onclose handles cleanup and broker failover.
    };
  }

  private startPingLoop(socket: WebSocket): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
    }
    this.pingTimer = window.setInterval(() => {
      if (this.ws === socket && socket.readyState === WebSocket.OPEN) {
        try {
          socket.send(encodePingReqPacket());
        } catch {
          socket.close();
        }
      }
    }, PING_INTERVAL_MS);
  }

  private scheduleReconnect(rotateBroker: boolean): void {
    if (this.destroyed) {
      return;
    }
    if (rotateBroker) {
      this.brokerIndex = (this.brokerIndex + 1) % this.brokers.length;
    }
    const delay = Math.min(8000, 900 * Math.pow(1.5, this.reconnectAttempts));
    this.reconnectAttempts += 1;
    this.reconnectTimer = window.setTimeout(() => this.connectNext(), delay);
  }

  private handlePublishedPayload(bytes: Uint8Array): void {
    try {
      const parsed = JSON.parse(decoder.decode(bytes)) as EncryptedEnvelope;
      if (
        !parsed ||
        typeof parsed.id !== 'string' ||
        typeof parsed.senderId !== 'string' ||
        typeof parsed.iv !== 'string' ||
        typeof parsed.ciphertext !== 'string'
      ) {
        return;
      }
      // Ignore our own echoed messages from the pub/sub topic.
      if (parsed.senderId === this.peerId) {
        return;
      }
      this.options.onEnvelope(parsed);
    } catch {
      // Ignore undecodable or corrupted broker frames.
    }
  }
}
