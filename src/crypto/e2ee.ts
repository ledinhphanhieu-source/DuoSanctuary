const encoder = new TextEncoder();
const decoder = new TextDecoder();

const PBKDF2_ITERATIONS = 310_000;
const SALT_ROOM_HASH = 'duo-sanctuary:v1:blind-room-id';
const SALT_MASTER_KEY = 'duo-sanctuary:v1:master-e2ee-key';
const SALT_STORAGE_KEY = 'duo-sanctuary:v1:local-vault-key';
const HKDF_INFO_SESSION = 'duo-sanctuary:v1:session-aes-gcm';
const IV_BYTES = 12;
const CHUNK_INDEX_BYTES = 4;
const BASE64_CHUNK_SIZE = 0x8000;

export const SAFETY_EMOJI_PALETTE: readonly string[] = [
  '🌙', '🌸', '🔥', '🍀', '🦋', '🌊', '🍓', '🎧',
  '⭐', '🌈', '🐝', '🍒', '🌵', '🎈', '🎸', '🦊',
  '🐼', '🦚', '🌻', '🍉', '☕', '🍩', '🚀', '💎',
  '🎵', '🌴', '🦄', '🍎', '⚡', '🌺', '🐳', '🧸',
  '🎯', '🍇', '🍁', '🦉', '🎀', '🪐', '🍋', '🐬',
  '🌹', '🍿', '🎨', '🐧', '🍯', '✨', '🌷', '🐱',
  '🧁', '🌻', '🍄', '🐰', '💌', '🔑', '🛡️', '💫',
  '🍑', '🪷', '🐢', '🍦', '🎐', '🧩', '🌞', '💖',
];

const PASSPHRASE_WORDS: readonly string[] = [
  'anhduong', 'binhminh', 'canhdong', 'daiduong', 'emdem', 'hoahong',
  'hoanghon', 'huongduong', 'kyniem', 'langman', 'mattrang', 'maytrang',
  'muathu', 'muaxuan', 'ngoinha', 'ngoisao', 'nangam', 'nuocmat',
  'phongcanh', 'quynhhuong', 'rungxanh', 'songbien', 'suongmu', 'thanhxuan',
  'thienha', 'tinhyeu', 'tramnam', 'trangan', 'trongveo', 'tuyettrang',
  'vanvat', 'vinhcuu', 'yeuthuong', 'baovang', 'bengoan', 'camtu',
  'chieutim', 'chimsao', 'codoc', 'dautay', 'denlong', 'dongsong',
  'giomua', 'hanhphuc', 'hoadao', 'hoamai', 'khatkhao', 'luabong',
  'matngot', 'mongmo', 'nhatky', 'phiasau', 'senvang', 'thanhbinh',
  'thuongnho', 'tieutam', 'trai tim'.replace(' ', ''), 'vungtay', 'xanhngat', 'yenbinh',
  'ngaymoi', 'cungnhau', 'riengtu', 'bimat',
];

export interface DerivedRoomKeys {
  roomHash: string;
  masterKey: CryptoKey;
  storageKey: CryptoKey;
}

export interface EphemeralEcdh {
  privateKey: CryptoKey;
  publicKeyJwk: JsonWebKey;
}

export interface EcdhSessionResult {
  sessionKey: CryptoKey;
  safetyFingerprint: string[];
}

export interface EncryptedBlobPayload {
  iv: string;
  ciphertext: string;
}

export function toArrayBuffer(view: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy.buffer;
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const clean = hex.trim().toLowerCase();
  if (clean.length % 2 !== 0) {
    throw new Error('Invalid hex string length');
  }
  const out = new Uint8Array(new ArrayBuffer(clean.length / 2));
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_SIZE) {
    const slice = bytes.subarray(offset, Math.min(offset + BASE64_CHUNK_SIZE, bytes.length));
    let chunk = '';
    for (let i = 0; i < slice.length; i += 1) {
      chunk += String.fromCharCode(slice[i]);
    }
    binary += chunk;
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bufferToBase64(buffer: ArrayBuffer): string {
  return bytesToBase64(new Uint8Array(buffer));
}

export async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return bytesToHex(new Uint8Array(digest));
}

export function normalizePassphrase(passphrase: string): string {
  return passphrase.normalize('NFKC').trim();
}

export function generateSecretPassphrase(wordCount = 6): string {
  const indices = new Uint32Array(wordCount);
  crypto.getRandomValues(indices);
  const words: string[] = [];
  for (let i = 0; i < wordCount; i += 1) {
    words.push(PASSPHRASE_WORDS[indices[i] % PASSPHRASE_WORDS.length]);
  }
  const pin = new Uint16Array(1);
  crypto.getRandomValues(pin);
  return `${words.join('-')}-${(pin[0] % 900) + 100}`;
}

export function estimateEntropyBits(passphrase: string): number {
  const clean = normalizePassphrase(passphrase);
  if (clean.length === 0) {
    return 0;
  }
  let pool = 0;
  if (/[a-z]/.test(clean)) pool += 26;
  if (/[A-Z]/.test(clean)) pool += 26;
  if (/[0-9]/.test(clean)) pool += 10;
  if (/[^a-zA-Z0-9\s]/.test(clean)) pool += 32;
  if (/\s/.test(clean)) pool += 4;
  if (pool === 0) pool = 16;
  const wordCount = clean.split(/[\s-_]+/).filter(Boolean).length;
  const charBits = clean.length * Math.log2(pool);
  const wordBonus = wordCount >= 4 ? wordCount * 2 : 0;
  return Math.round(Math.min(160, charBits * 0.72 + wordBonus));
}

export async function deriveRoomKeys(passphrase: string): Promise<DerivedRoomKeys> {
  const normalized = normalizePassphrase(passphrase);
  if (normalized.length < 8) {
    throw new Error('Mật khẩu chung cần tối thiểu 8 ký tự để đảm bảo an toàn E2EE.');
  }

  const baseKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(encoder.encode(normalized)),
    'PBKDF2',
    false,
    ['deriveBits', 'deriveKey']
  );

  const [roomBits, masterKey, storageKey] = await Promise.all([
    crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        hash: 'SHA-256',
        salt: toArrayBuffer(encoder.encode(SALT_ROOM_HASH)),
        iterations: PBKDF2_ITERATIONS,
      },
      baseKey,
      256
    ),
    crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        hash: 'SHA-256',
        salt: toArrayBuffer(encoder.encode(SALT_MASTER_KEY)),
        iterations: PBKDF2_ITERATIONS,
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    ),
    crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        hash: 'SHA-256',
        salt: toArrayBuffer(encoder.encode(SALT_STORAGE_KEY)),
        iterations: PBKDF2_ITERATIONS,
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    ),
  ]);

  return {
    roomHash: bytesToHex(new Uint8Array(roomBits)),
    masterKey,
    storageKey,
  };
}

export async function generateEphemeralEcdh(): Promise<EphemeralEcdh> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits']
  );
  const publicKeyJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return {
    privateKey: pair.privateKey,
    publicKeyJwk,
  };
}

function canonicalJwkString(jwk: JsonWebKey): string {
  return `${jwk.kty ?? ''}:${jwk.crv ?? ''}:${jwk.x ?? ''}:${jwk.y ?? ''}`;
}

export async function computeSafetyFingerprint(
  keyA: JsonWebKey,
  keyB: JsonWebKey,
  roomHash: string
): Promise<string[]> {
  const pair = [canonicalJwkString(keyA), canonicalJwkString(keyB)].sort();
  const material = `${pair[0]}|${pair[1]}|${roomHash}`;
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', toArrayBuffer(encoder.encode(material)))
  );
  const emojis: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    emojis.push(SAFETY_EMOJI_PALETTE[digest[i] % SAFETY_EMOJI_PALETTE.length]);
  }
  return emojis;
}

export async function deriveEcdhSession(
  myPrivateKey: CryptoKey,
  peerPublicJwk: JsonWebKey,
  roomHash: string,
  myPublicJwk: JsonWebKey
): Promise<EcdhSessionResult> {
  const peerPublicKey = await crypto.subtle.importKey(
    'jwk',
    peerPublicJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: peerPublicKey },
    myPrivateKey,
    256
  );

  const hkdfBaseKey = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, [
    'deriveKey',
  ]);

  const sessionKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(hexToBytes(roomHash)),
      info: toArrayBuffer(encoder.encode(HKDF_INFO_SESSION)),
    },
    hkdfBaseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  const safetyFingerprint = await computeSafetyFingerprint(myPublicJwk, peerPublicJwk, roomHash);
  return { sessionKey, safetyFingerprint };
}

export async function encryptPayload<T>(
  key: CryptoKey,
  data: T
): Promise<EncryptedBlobPayload> {
  const iv = new Uint8Array(new ArrayBuffer(IV_BYTES));
  crypto.getRandomValues(iv);
  const plaintext = toArrayBuffer(encoder.encode(JSON.stringify(data)));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  return {
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
  };
}

export async function decryptPayload<T>(
  key: CryptoKey,
  ivBase64: string,
  ciphertextBase64: string
): Promise<T> {
  const iv = base64ToBytes(ivBase64);
  const ciphertext = base64ToBytes(ciphertextBase64);
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    key,
    toArrayBuffer(ciphertext)
  );
  return JSON.parse(decoder.decode(decrypted)) as T;
}

export async function encryptBinaryChunk(
  key: CryptoKey,
  plainChunk: ArrayBuffer,
  transferId: string,
  chunkIndex: number
): Promise<ArrayBuffer> {
  const iv = new Uint8Array(new ArrayBuffer(IV_BYTES));
  crypto.getRandomValues(iv);
  const additionalData = toArrayBuffer(encoder.encode(`${transferId}:${chunkIndex}`));

  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData },
    key,
    plainChunk
  );

  const packet = new Uint8Array(new ArrayBuffer(IV_BYTES + CHUNK_INDEX_BYTES + encrypted.byteLength));
  packet.set(iv, 0);
  const view = new DataView(packet.buffer);
  view.setUint32(IV_BYTES, chunkIndex, false);
  packet.set(new Uint8Array(encrypted), IV_BYTES + CHUNK_INDEX_BYTES);
  return packet.buffer;
}

export async function decryptBinaryChunk(
  key: CryptoKey,
  packet: ArrayBuffer,
  transferId: string
): Promise<{ chunkIndex: number; data: ArrayBuffer }> {
  if (packet.byteLength <= IV_BYTES + CHUNK_INDEX_BYTES) {
    throw new Error('Encrypted chunk packet too short');
  }
  const bytes = new Uint8Array(packet);
  const iv = new Uint8Array(new ArrayBuffer(IV_BYTES));
  iv.set(bytes.subarray(0, IV_BYTES));

  const view = new DataView(packet);
  const chunkIndex = view.getUint32(IV_BYTES, false);

  const ciphertextSlice = bytes.subarray(IV_BYTES + CHUNK_INDEX_BYTES);
  const additionalData = toArrayBuffer(encoder.encode(`${transferId}:${chunkIndex}`));

  const data = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData },
    key,
    toArrayBuffer(ciphertextSlice)
  );
  return { chunkIndex, data };
}

export function createRandomId(): string {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytesToHex(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
