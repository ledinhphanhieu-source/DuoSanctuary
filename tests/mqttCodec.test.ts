import { describe, expect, it } from 'vitest';
import {
  MqttStreamParser,
  decodeRemainingLength,
  encodeConnectPacket,
  encodePingReqPacket,
  encodePublishPacket,
  encodeRemainingLength,
  encodeSubscribePacket,
} from '../src/network/mqttCodec';

describe('MQTT v3.1.1 Binary Codec', () => {
  it('encodes and decodes multi-byte remaining length including >200 KB payloads', () => {
    for (const value of [0, 127, 128, 16_383, 16_384, 210_543, 2_097_151]) {
      const encoded = encodeRemainingLength(value);
      const decoded = decodeRemainingLength(encoded, 0);
      expect(decoded).toEqual({ value, bytesUsed: encoded.byteLength });
    }
    expect(decodeRemainingLength(new Uint8Array([0x80]), 0)).toBeNull();
  });

  it('encodes CONNECT with Last Will, SUBSCRIBE, PUBLISH, and PINGREQ cleanly', () => {
    const willPayload = new TextEncoder().encode('{"kind":"peer-bye"}');
    const connect = new Uint8Array(
      encodeConnectPacket({
        clientId: 'ds-test-client-01',
        keepAliveSec: 45,
        willTopic: 'duo-sanctuary/v2/room',
        willPayload,
      })
    );
    expect(connect[0]).toBe(0x10);
    // Protocol name "MQTT" + level 4
    expect(new TextDecoder().decode(connect.subarray(4, 8))).toBe('MQTT');
    expect(connect[8]).toBe(0x04);
    expect(connect[9]).toBe(0x06); // Clean Session | Will Flag

    const sub = new Uint8Array(encodeSubscribePacket(42, 'duo-sanctuary/v2/room'));
    expect(sub[0]).toBe(0x82);

    const ping = new Uint8Array(encodePingReqPacket());
    expect(Array.from(ping)).toEqual([0xc0, 0x00]);
  });

  it('parses split frames and coalesced packets in one WebSocket message', () => {
    const parser = new MqttStreamParser();
    const connack = new Uint8Array([0x20, 0x02, 0x00, 0x00]);
    const suback = new Uint8Array([0x90, 0x03, 0x00, 0x07, 0x00]);
    const payload = new Uint8Array(210_000);
    for (let i = 0; i < payload.length; i += 1) {
      payload[i] = i % 253;
    }
    const publish = new Uint8Array(encodePublishPacket('duo-sanctuary/v2/abc', payload));
    const pingresp = new Uint8Array([0xd0, 0x00]);

    // Concatenate everything into one buffer, then feed in arbitrary split slices.
    const stream = new Uint8Array(
      connack.length + suback.length + publish.length + pingresp.length
    );
    let pos = 0;
    for (const part of [connack, suback, publish, pingresp]) {
      stream.set(part, pos);
      pos += part.length;
    }

    const received = [
      ...parser.push(stream.subarray(0, 2)), // half CONNACK
      ...parser.push(stream.subarray(2, 120_000)), // rest of CONNACK + SUBACK + part of PUBLISH
      ...parser.push(stream.subarray(120_000)), // rest of PUBLISH + PINGRESP
    ];

    expect(received).toHaveLength(4);
    expect(received[0]).toEqual({ type: 'connack', returnCode: 0 });
    expect(received[1]).toEqual({ type: 'suback', packetId: 7 });
    expect(received[2].type).toBe('publish');
    if (received[2].type === 'publish') {
      expect(received[2].topic).toBe('duo-sanctuary/v2/abc');
      expect(received[2].payload.byteLength).toBe(210_000);
      expect(received[2].payload[12345]).toBe(12345 % 253);
      expect(received[2].payload[209_999]).toBe(209_999 % 253);
    }
    expect(received[3]).toEqual({ type: 'pingresp' });
  });
});
