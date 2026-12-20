import { describe, expect, it } from 'vitest';
import {
  base64ToBytes,
  bytesToBase64,
  computeSafetyFingerprint,
  decryptBinaryChunk,
  decryptPayload,
  deriveEcdhSession,
  deriveRoomKeys,
  encryptBinaryChunk,
  encryptPayload,
  estimateEntropyBits,
  generateEphemeralEcdh,
  generateSecretPassphrase,
  sha256Hex,
} from '../src/crypto/e2ee';

describe('E2EE Cryptography Suite', () => {
  it('derives deterministic domain-separated keys from shared passphrase', async () => {
    const alice = await deriveRoomKeys('mat-khau-bi-mat-cua-hai-dua-2026');
    const bob = await deriveRoomKeys('mat-khau-bi-mat-cua-hai-dua-2026');
    const eve = await deriveRoomKeys('mat-khau-khac-hoan-toan-2026');

    expect(alice.roomHash).toMatch(/^[a-f0-9]{64}$/);
    expect(alice.roomHash).toBe(bob.roomHash);
    expect(alice.roomHash).not.toBe(eve.roomHash);

    // Non-extractable CryptoKeys protect key material from accidental exfiltration.
    expect(alice.masterKey.extractable).toBe(false);
    expect(alice.storageKey.extractable).toBe(false);

    // Ensure masterKey and storageKey are cryptographically independent.
    const encrypted = await encryptPayload(alice.masterKey, { secret: 'em yeu anh' });
    await expect(
      decryptPayload(alice.storageKey, encrypted.iv, encrypted.ciphertext)
    ).rejects.toThrow();
  });

  it('encrypts and decrypts payloads, rejecting tampered ciphertext', async () => {
    const keys = await deriveRoomKeys('duo-sanctuary-test-passphrase-99');
    const message = { text: 'Gửi người thương từ E2EE', ts: 1766210416000 };

    const encrypted = await encryptPayload(keys.masterKey, message);
    const decrypted = await decryptPayload<typeof message>(
      keys.masterKey,
      encrypted.iv,
      encrypted.ciphertext
    );
    expect(decrypted).toEqual(message);

    // Flip one byte in ciphertext and verify AES-GCM auth tag rejects it.
    const bytes = base64ToBytes(encrypted.ciphertext);
    bytes[0] ^= 0xff;
    const tampered = bytesToBase64(bytes);
    await expect(
      decryptPayload(keys.masterKey, encrypted.iv, tampered)
    ).rejects.toThrow();
  });

  it('handles 2 MB binary base64 round-trip without call stack overflow', () => {
    const size = 2 * 1024 * 1024;
    const source = new Uint8Array(size);
    for (let i = 0; i < size; i += 1) {
      source[i] = i % 251;
    }

    const encoded = bytesToBase64(source);
    const decoded = base64ToBytes(encoded);
    expect(decoded.byteLength).toBe(size);
    expect(decoded[0]).toBe(0);
    expect(decoded[123456]).toBe(123456 % 251);
    expect(decoded[size - 1]).toBe((size - 1) % 251);
  });

  it('agrees on forward-secret ECDH P-256 session key and identical 6-emoji SAS', async () => {
    const shared = await deriveRoomKeys('forward-secret-couple-key-2026');
    const aliceEcdh = await generateEphemeralEcdh();
    const bobEcdh = await generateEphemeralEcdh();

    const aliceSession = await deriveEcdhSession(
      aliceEcdh.privateKey,
      bobEcdh.publicKeyJwk,
      shared.roomHash,
      aliceEcdh.publicKeyJwk
    );
    const bobSession = await deriveEcdhSession(
      bobEcdh.privateKey,
      aliceEcdh.publicKeyJwk,
      shared.roomHash,
      bobEcdh.publicKeyJwk
    );

    expect(aliceSession.safetyFingerprint).toHaveLength(6);
    expect(aliceSession.safetyFingerprint).toEqual(bobSession.safetyFingerprint);

    // Order-independent fingerprint check.
    const reverseSas = await computeSafetyFingerprint(
      bobEcdh.publicKeyJwk,
      aliceEcdh.publicKeyJwk,
      shared.roomHash
    );
    expect(reverseSas).toEqual(aliceSession.safetyFingerprint);

    const enc = await encryptPayload(aliceSession.sessionKey, { hi: 'secret-note' });
    const dec = await decryptPayload<{ hi: string }>(
      bobSession.sessionKey,
      enc.iv,
      enc.ciphertext
    );
    expect(dec.hi).toBe('secret-note');
  });

  it('encrypts binary file chunks with AAD binding transferId and chunkIndex', async () => {
    const keys = await deriveRoomKeys('binary-chunk-aad-verification-key');
    const transferId = '11111111-2222-3333-4444-555555555555';
    const raw = new Uint8Array(65_536);
    for (let i = 0; i < raw.length; i += 1) {
      raw[i] = (i * 17) & 0xff;
    }

    const packet = await encryptBinaryChunk(keys.masterKey, raw.buffer, transferId, 7);
    const decrypted = await decryptBinaryChunk(keys.masterKey, packet, transferId);
    expect(decrypted.chunkIndex).toBe(7);
    expect(await sha256Hex(decrypted.data)).toBe(await sha256Hex(raw.buffer));

    // Wrong transferId must fail AAD check.
    await expect(
      decryptBinaryChunk(keys.masterKey, packet, '99999999-2222-3333-4444-555555555555')
    ).rejects.toThrow();

    // Tampered chunkIndex header (bytes 12..15) must fail AAD check.
    const tampered = new Uint8Array(packet.slice(0));
    new DataView(tampered.buffer).setUint32(12, 8, false);
    await expect(decryptBinaryChunk(keys.masterKey, tampered.buffer, transferId)).rejects.toThrow();
  });

  it('generates strong random Vietnamese couple passphrases', () => {
    const generated = generateSecretPassphrase(6);
    expect(generated.split('-').length).toBeGreaterThanOrEqual(6);
    expect(estimateEntropyBits(generated)).toBeGreaterThanOrEqual(75);
  });
});
