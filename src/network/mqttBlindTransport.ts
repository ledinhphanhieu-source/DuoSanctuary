import type { EncryptedEnvelope } from '../shared/protocol';
import {
  MqttStreamParser,
  encodeConnectPacket,
  encodeDisconnectPacket,
  encodePingReqPacket,
  encodePublishPacket,
  encodeSubscribePacket,
} from './mqttCodec';

/**
 * Dual-broker simultaneous mesh eliminates split-brain failures where Phone A
 * lands on broker[0] and Phone B fails over to broker[1]. Both brokers receive
 * every AES-256-GCM envelope; receivers deduplicate by envelope.id in O(1).
 */
export const DEFAULT_MQTT_BROKERS: readonly string[] = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];

const CONNECT_TIMEOUT_MS = 12_000;
const PING_INTERVAL_MS = 20_000;
const KEEP_ALIVE_SEC = 45;
const MAX_SEEN_IDS = 500;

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

interface BrokerLink {
  url: string;
  ws: WebSocket | null;
  parser: MqttStreamParser;
  ready: boolean;
  packetIdCounter: number;
  pingTimer: number | null;
  connectTimer: number | null;
  reconnectTimer: number | null;
  reconnectAttempts: number;
}

export class MqttBlindTransport {
  private readonly topic: string;
  private readonly peerId: string;
  private readonly links: BrokerLink[];
  private readonly options: MqttBlindTransportOptions;
  private readonly seenOrder: string[] = [];
  private readonly seenSet = new Set<string>();

  private destroyed = false;
  private anyReadyNotified = false;
  private lastWillPayload: Uint8Array | null = null;

  public constructor(options: MqttBlindTransportOptions) {
    this.options = options;
    this.topic = `duo-sanctuary/v2/${options.roomHash}`;
    this.peerId = options.peerId;
    const brokerUrls = options.brokers ?? DEFAULT_MQTT_BROKERS;
    this.links = brokerUrls.map((url) => ({
      url,
      ws: null,
      parser: new MqttStreamParser(),
      ready: false,
      packetIdCounter: 1,
      pingTimer: null,
      connectTimer: null,
      reconnectTimer: null,
      reconnectAttempts: 0,
    }));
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
    for (const link of this.links) {
      this.connectLink(link);
    }
  }

  public isReady(): boolean {
    return this.links.some((link) => link.ready && link.ws !== null && link.ws.readyState === WebSocket.OPEN);
  }

  public publishEnvelope(envelope: EncryptedEnvelope): boolean {
    const payload = encoder.encode(JSON.stringify(envelope));
    const packet = encodePublishPacket(this.topic, payload);
    let sentCount = 0;
    for (const link of this.links) {
      if (link.ready && link.ws && link.ws.readyState === WebSocket.OPEN) {
        try {
          link.ws.send(packet);
          sentCount += 1;
        } catch {
          // Other active broker(s) still deliver seamlessly.
        }
      }
    }
    return sentCount > 0;
  }

  public destroy(byeEnvelope?: EncryptedEnvelope | null): void {
    this.destroyed = true;
    const byePacket = byeEnvelope
      ? encodePublishPacket(this.topic, encoder.encode(JSON.stringify(byeEnvelope)))
      : null;

    for (const link of this.links) {
      const wasReady = link.ready;
      link.ready = false;
      this.clearLinkTimers(link);
      if (link.ws) {
        if (link.ws.readyState === WebSocket.OPEN) {
          if (wasReady && byePacket) {
            try {
              link.ws.send(byePacket);
            } catch {
              // Ignore final bye send error.
            }
          }
          try {
            link.ws.send(encodeDisconnectPacket());
          } catch {
            // Ignore disconnect send error.
          }
        }
        link.ws.onopen = null;
        link.ws.onmessage = null;
        link.ws.onclose = null;
        link.ws.onerror = null;
        try {
          link.ws.close(1000, 'Closed');
        } catch {
          // Ignore close error.
        }
        link.ws = null;
      }
      link.parser.reset();
    }
    this.seenOrder.length = 0;
    this.seenSet.clear();
  }

  private clearLinkTimers(link: BrokerLink): void {
    if (link.pingTimer !== null) {
      window.clearInterval(link.pingTimer);
      link.pingTimer = null;
    }
    if (link.connectTimer !== null) {
      window.clearTimeout(link.connectTimer);
      link.connectTimer = null;
    }
    if (link.reconnectTimer !== null) {
      window.clearTimeout(link.reconnectTimer);
      link.reconnectTimer = null;
    }
  }

  private connectLink(link: BrokerLink): void {
    if (this.destroyed) {
      return;
    }
    this.clearLinkTimers(link);
    link.parser.reset();
    link.ready = false;

    let socket: WebSocket;
    try {
      socket = new WebSocket(link.url, 'mqtt');
    } catch {
      this.scheduleLinkReconnect(link);
      return;
    }
    socket.binaryType = 'arraybuffer';
    link.ws = socket;

    link.connectTimer = window.setTimeout(() => {
      if (!link.ready && link.ws === socket) {
        try {
          socket.close();
        } catch {
          // Trigger retry.
        }
      }
    }, CONNECT_TIMEOUT_MS);

    socket.onopen = () => {
      if (this.destroyed || link.ws !== socket) {
        return;
      }
      const clientId = `ds-${this.peerId.slice(0, 10)}-${Math.floor(Math.random() * 99999)}`;
      const connectPkt = encodeConnectPacket({
        clientId,
        keepAliveSec: KEEP_ALIVE_SEC,
        willTopic: this.lastWillPayload ? this.topic : undefined,
        willPayload: this.lastWillPayload ?? undefined,
      });
      socket.send(connectPkt);
    };

    socket.onmessage = (event) => {
      if (this.destroyed || link.ws !== socket || !(event.data instanceof ArrayBuffer)) {
        return;
      }
      let packets;
      try {
        packets = link.parser.push(event.data);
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
          const subId = link.packetIdCounter++;
          if (link.packetIdCounter > 65000) link.packetIdCounter = 1;
          socket.send(encodeSubscribePacket(subId, this.topic));
        } else if (pkt.type === 'suback') {
          if (link.connectTimer !== null) {
            window.clearTimeout(link.connectTimer);
            link.connectTimer = null;
          }
          link.ready = true;
          link.reconnectAttempts = 0;
          this.startPingLoop(link, socket);
          if (!this.anyReadyNotified) {
            this.anyReadyNotified = true;
          }
          this.options.onReady();
        } else if (pkt.type === 'publish' && pkt.topic === this.topic) {
          this.handlePublishedPayload(pkt.payload);
        }
      }
    };

    socket.onclose = () => {
      if (this.destroyed || link.ws !== socket) {
        return;
      }
      link.ws = null;
      link.ready = false;
      this.clearLinkTimers(link);
      if (!this.isReady()) {
        this.anyReadyNotified = false;
        this.options.onDisconnected();
      }
      this.scheduleLinkReconnect(link);
    };

    socket.onerror = () => {
      // onclose handles cleanup and retry.
    };
  }

  private startPingLoop(link: BrokerLink, socket: WebSocket): void {
    if (link.pingTimer !== null) {
      window.clearInterval(link.pingTimer);
    }
    link.pingTimer = window.setInterval(() => {
      if (link.ws === socket && socket.readyState === WebSocket.OPEN) {
        try {
          socket.send(encodePingReqPacket());
        } catch {
          socket.close();
        }
      }
    }, PING_INTERVAL_MS);
  }

  private scheduleLinkReconnect(link: BrokerLink): void {
    if (this.destroyed) {
      return;
    }
    const delay = Math.min(10_000, 1200 * Math.pow(1.5, link.reconnectAttempts));
    link.reconnectAttempts += 1;
    link.reconnectTimer = window.setTimeout(() => this.connectLink(link), delay);
  }

  private markSeen(id: string): boolean {
    if (this.seenSet.has(id)) {
      return false;
    }
    this.seenSet.add(id);
    this.seenOrder.push(id);
    if (this.seenOrder.length > MAX_SEEN_IDS) {
      const oldest = this.seenOrder.shift();
      if (oldest) {
        this.seenSet.delete(oldest);
      }
    }
    return true;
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
      if (parsed.senderId === this.peerId) {
        return;
      }
      if (!this.markSeen(parsed.id)) {
        return;
      }
      this.options.onEnvelope(parsed);
    } catch {
      // Ignore undecodable or corrupted broker frames.
    }
  }
}
