const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type ParsedMqttPacket =
  | { type: 'connack'; returnCode: number }
  | { type: 'suback'; packetId: number }
  | { type: 'publish'; topic: string; payload: Uint8Array }
  | { type: 'pingresp' };

export function encodeRemainingLength(length: number): Uint8Array {
  if (length < 0 || length > 268_435_455) {
    throw new RangeError(`MQTT remaining length out of range: ${length}`);
  }
  const bytes: number[] = [];
  let x = length;
  do {
    let encodedByte = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) {
      encodedByte |= 0x80;
    }
    bytes.push(encodedByte);
  } while (x > 0);
  return new Uint8Array(bytes);
}

export function decodeRemainingLength(
  buf: Uint8Array,
  offset: number
): { value: number; bytesUsed: number } | null {
  let multiplier = 1;
  let value = 0;
  let bytesUsed = 0;

  while (true) {
    if (offset + bytesUsed >= buf.length) {
      return null;
    }
    const encodedByte = buf[offset + bytesUsed];
    value += (encodedByte & 0x7f) * multiplier;
    bytesUsed += 1;
    if ((encodedByte & 0x80) === 0) {
      return { value, bytesUsed };
    }
    multiplier *= 128;
    if (bytesUsed > 4) {
      throw new Error('Malformed MQTT remaining length');
    }
  }
}

function encodeUtf8String(value: string): Uint8Array {
  const bytes = encoder.encode(value);
  const out = new Uint8Array(2 + bytes.length);
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function encodeBinaryField(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(2 + bytes.length);
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function concatUint8(parts: Uint8Array[]): ArrayBuffer {
  let total = 0;
  for (const part of parts) {
    total += part.byteLength;
  }
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out.buffer;
}

export interface MqttConnectOptions {
  clientId: string;
  keepAliveSec: number;
  willTopic?: string;
  willPayload?: Uint8Array;
}

export function encodeConnectPacket(opts: MqttConnectOptions): ArrayBuffer {
  const hasWill = Boolean(opts.willTopic && opts.willPayload);
  // Clean Session = 0x02; Will Flag = 0x04 (QoS 0, Retain 0)
  const connectFlags = hasWill ? 0x02 | 0x04 : 0x02;

  const variableHeader = new Uint8Array([
    0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, // "MQTT"
    0x04, // Protocol Level 4 (MQTT 3.1.1)
    connectFlags,
    (opts.keepAliveSec >> 8) & 0xff,
    opts.keepAliveSec & 0xff,
  ]);

  const payloadParts: Uint8Array[] = [encodeUtf8String(opts.clientId)];
  if (hasWill && opts.willTopic && opts.willPayload) {
    payloadParts.push(encodeUtf8String(opts.willTopic));
    payloadParts.push(encodeBinaryField(opts.willPayload));
  }

  let bodyLength = variableHeader.byteLength;
  for (const p of payloadParts) {
    bodyLength += p.byteLength;
  }

  return concatUint8([
    new Uint8Array([0x10]),
    encodeRemainingLength(bodyLength),
    variableHeader,
    ...payloadParts,
  ]);
}

export function encodeSubscribePacket(packetId: number, topic: string): ArrayBuffer {
  const idBytes = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
  const topicBytes = encodeUtf8String(topic);
  const qosByte = new Uint8Array([0x00]); // QoS 0
  const bodyLength = idBytes.byteLength + topicBytes.byteLength + qosByte.byteLength;

  return concatUint8([
    new Uint8Array([0x82]),
    encodeRemainingLength(bodyLength),
    idBytes,
    topicBytes,
    qosByte,
  ]);
}

export function encodePublishPacket(topic: string, payload: Uint8Array): ArrayBuffer {
  const topicBytes = encodeUtf8String(topic);
  const bodyLength = topicBytes.byteLength + payload.byteLength;

  return concatUint8([
    new Uint8Array([0x30]), // PUBLISH, QoS 0, Retain 0, Dup 0
    encodeRemainingLength(bodyLength),
    topicBytes,
    payload,
  ]);
}

export function encodePingReqPacket(): ArrayBuffer {
  return new Uint8Array([0xc0, 0x00]).buffer;
}

export function encodeDisconnectPacket(): ArrayBuffer {
  return new Uint8Array([0xe0, 0x00]).buffer;
}

export class MqttStreamParser {
  private buffer: Uint8Array = new Uint8Array(0);

  public push(chunk: ArrayBuffer | Uint8Array): ParsedMqttPacket[] {
    const incoming = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    if (incoming.byteLength === 0) {
      return [];
    }

    if (this.buffer.byteLength === 0) {
      this.buffer = incoming.slice();
    } else {
      const merged = new Uint8Array(this.buffer.byteLength + incoming.byteLength);
      merged.set(this.buffer, 0);
      merged.set(incoming, this.buffer.byteLength);
      this.buffer = merged;
    }

    const packets: ParsedMqttPacket[] = [];
    let offset = 0;

    while (offset < this.buffer.byteLength) {
      const headerByte = this.buffer[offset];
      const remLen = decodeRemainingLength(this.buffer, offset + 1);
      if (remLen === null) {
        break;
      }

      const packetStart = offset;
      const bodyStart = offset + 1 + remLen.bytesUsed;
      const packetEnd = bodyStart + remLen.value;
      if (packetEnd > this.buffer.byteLength) {
        break;
      }

      const packetType = headerByte >> 4;
      const body = this.buffer.subarray(bodyStart, packetEnd);

      switch (packetType) {
        case 2: // CONNACK
          if (body.byteLength >= 2) {
            packets.push({ type: 'connack', returnCode: body[1] });
          }
          break;
        case 9: // SUBACK
          if (body.byteLength >= 2) {
            packets.push({ type: 'suback', packetId: (body[0] << 8) | body[1] });
          }
          break;
        case 3: { // PUBLISH
          if (body.byteLength >= 2) {
            const topicLen = (body[0] << 8) | body[1];
            const topicStart = 2;
            const topicEnd = topicStart + topicLen;
            if (topicEnd <= body.byteLength) {
              const topic = decoder.decode(body.subarray(topicStart, topicEnd));
              const qos = (headerByte >> 1) & 0x03;
              const payloadStart = qos > 0 ? topicEnd + 2 : topicEnd;
              if (payloadStart <= body.byteLength) {
                packets.push({
                  type: 'publish',
                  topic,
                  payload: body.slice(payloadStart),
                });
              }
            }
          }
          break;
        }
        case 13: // PINGRESP
          packets.push({ type: 'pingresp' });
          break;
        default:
          break;
      }

      offset = packetEnd === packetStart ? packetEnd + 1 : packetEnd;
    }

    if (offset > 0) {
      this.buffer = offset >= this.buffer.byteLength ? new Uint8Array(0) : this.buffer.slice(offset);
    }

    return packets;
  }

  public reset(): void {
    this.buffer = new Uint8Array(0);
  }
}
