import {
  base64ToBytes,
  bytesToBase64,
  decryptPayload,
  encryptPayload,
  toArrayBuffer,
} from '../crypto/e2ee';
import type { SessionConfig } from '../network/types';

const PAIRING_STORAGE_KEY = 'duo-sanctuary:pairing-v1';
const DEVICE_KEY_DB_NAME = 'duo-sanctuary-device-key-v1';
const DEVICE_KEY_STORE = 'keys';
const DEVICE_KEY_ID = 'device-wrapping-key';
const PIN_PBKDF2_ITERATIONS = 150_000;

const encoder = new TextEncoder();

export interface SavedPairingAutoRecord {
  mode: 'auto';
  iv: string;
  ciphertext: string;
}

export interface SavedPairingPinRecord {
  mode: 'pin';
  salt: string;
  iv: string;
  ciphertext: string;
}

export type SavedPairingRecord = SavedPairingAutoRecord | SavedPairingPinRecord;

export type SavedPairingState =
  | { kind: 'none' }
  | { kind: 'pin-locked' }
  | { kind: 'auto'; config: SessionConfig };

function openDeviceKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DEVICE_KEY_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DEVICE_KEY_STORE)) {
        db.createObjectStore(DEVICE_KEY_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Không thể mở kho khóa thiết bị'));
  });
}

async function getOrCreateDeviceKey(): Promise<CryptoKey> {
  const db = await openDeviceKeyDb();
  try {
    const existing = await new Promise<CryptoKey | undefined>((resolve, reject) => {
      const tx = db.transaction(DEVICE_KEY_STORE, 'readonly');
      const req = tx.objectStore(DEVICE_KEY_STORE).get(DEVICE_KEY_ID);
      req.onsuccess = () => resolve(req.result as CryptoKey | undefined);
      req.onerror = () => reject(req.error ?? new Error('Lỗi đọc khóa thiết bị'));
    });

    if (existing) {
      return existing;
    }

    const generated = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(DEVICE_KEY_STORE, 'readwrite');
      tx.objectStore(DEVICE_KEY_STORE).put(generated, DEVICE_KEY_ID);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Lỗi lưu khóa thiết bị'));
    });

    return generated;
  } finally {
    db.close();
  }
}

async function readDeviceKeyIfExists(): Promise<CryptoKey | null> {
  if (typeof indexedDB === 'undefined') {
    return null;
  }
  const db = await openDeviceKeyDb();
  try {
    const existing = await new Promise<CryptoKey | undefined>((resolve, reject) => {
      const tx = db.transaction(DEVICE_KEY_STORE, 'readonly');
      const req = tx.objectStore(DEVICE_KEY_STORE).get(DEVICE_KEY_ID);
      req.onsuccess = () => resolve(req.result as CryptoKey | undefined);
      req.onerror = () => reject(req.error ?? new Error('Lỗi đọc khóa thiết bị'));
    });
    return existing ?? null;
  } finally {
    db.close();
  }
}

async function derivePinKey(pin: string, saltBytes: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(encoder.encode(`duo-pin:v1:${pin}`)),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: toArrayBuffer(saltBytes),
      iterations: PIN_PBKDF2_ITERATIONS,
    },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

function readRawRecord(): SavedPairingRecord | null {
  try {
    const raw = localStorage.getItem(PAIRING_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<SavedPairingRecord>;
    if (parsed.mode === 'auto' && typeof parsed.iv === 'string' && typeof parsed.ciphertext === 'string') {
      return parsed as SavedPairingAutoRecord;
    }
    if (
      parsed.mode === 'pin' &&
      typeof parsed.salt === 'string' &&
      typeof parsed.iv === 'string' &&
      typeof parsed.ciphertext === 'string'
    ) {
      return parsed as SavedPairingPinRecord;
    }
    return null;
  } catch {
    return null;
  }
}

export function isPairingPinProtected(): boolean {
  return readRawRecord()?.mode === 'pin';
}

export function hasSavedPairing(): boolean {
  return readRawRecord() !== null;
}

export async function savePairing(config: SessionConfig, pin?: string): Promise<void> {
  const trimmedPin = pin?.trim() ?? '';
  if (trimmedPin.length > 0) {
    if (!/^\d{4}$/.test(trimmedPin)) {
      throw new Error('Mã PIN mở nhanh phải gồm đúng 4 chữ số.');
    }
    const salt = new Uint8Array(new ArrayBuffer(16));
    crypto.getRandomValues(salt);
    const pinKey = await derivePinKey(trimmedPin, salt);
    const encrypted = await encryptPayload(pinKey, config);
    const record: SavedPairingPinRecord = {
      mode: 'pin',
      salt: bytesToBase64(salt),
      iv: encrypted.iv,
      ciphertext: encrypted.ciphertext,
    };
    localStorage.setItem(PAIRING_STORAGE_KEY, JSON.stringify(record));
    return;
  }

  const deviceKey = await getOrCreateDeviceKey();
  const encrypted = await encryptPayload(deviceKey, config);
  const record: SavedPairingAutoRecord = {
    mode: 'auto',
    iv: encrypted.iv,
    ciphertext: encrypted.ciphertext,
  };
  localStorage.setItem(PAIRING_STORAGE_KEY, JSON.stringify(record));
}

export async function tryAutoLoadPairing(): Promise<SavedPairingState> {
  const record = readRawRecord();
  if (!record) {
    return { kind: 'none' };
  }
  if (record.mode === 'pin') {
    return { kind: 'pin-locked' };
  }
  try {
    const deviceKey = await readDeviceKeyIfExists();
    if (!deviceKey) {
      return { kind: 'none' };
    }
    const config = await decryptPayload<SessionConfig>(
      deviceKey,
      record.iv,
      record.ciphertext
    );
    if (!config.passphrase || !config.relayMode) {
      return { kind: 'none' };
    }
    return { kind: 'auto', config };
  } catch {
    return { kind: 'none' };
  }
}

export async function unlockPairingWithPin(pin: string): Promise<SessionConfig> {
  const record = readRawRecord();
  if (!record || record.mode !== 'pin') {
    throw new Error('Không tìm thấy cấu hình khóa PIN trên máy này.');
  }
  try {
    const saltBytes = base64ToBytes(record.salt);
    const pinKey = await derivePinKey(pin, saltBytes);
    return await decryptPayload<SessionConfig>(pinKey, record.iv, record.ciphertext);
  } catch {
    throw new Error('Mã PIN không đúng');
  }
}

export async function clearSavedPairing(): Promise<void> {
  try {
    localStorage.removeItem(PAIRING_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors.
  }
  if (typeof indexedDB === 'undefined') {
    return;
  }
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(DEVICE_KEY_DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
}
