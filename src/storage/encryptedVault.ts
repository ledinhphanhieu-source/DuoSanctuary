import { decryptPayload, encryptPayload } from '../crypto/e2ee';
import type { ChatMessage, PersistedChatMessage } from '../network/types';

export type StorageMode = 'indexeddb' | 'ram';

const DB_NAME = 'duo-sanctuary-vault-v1';
const STORE_NAME = 'messages';
const DB_VERSION = 1;

interface EncryptedVaultRecord {
  id: string;
  roomHash: string;
  timestamp: number;
  iv: string;
  ciphertext: string;
}

function toPersisted(message: ChatMessage): PersistedChatMessage {
  const { objectUrl: _objectUrl, ...rest } = message;
  return rest;
}

function openVaultDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('by_roomHash', 'roomHash', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Không thể mở kho mã hóa IndexedDB'));
  });
}

export class EncryptedVault {
  private mode: StorageMode;
  private dbPromise: Promise<IDBDatabase> | null = null;

  public constructor(mode: StorageMode) {
    this.mode = mode;
  }

  public setMode(mode: StorageMode): void {
    this.mode = mode;
  }

  public getMode(): StorageMode {
    return this.mode;
  }

  public async saveMessage(
    roomHash: string,
    storageKey: CryptoKey,
    message: ChatMessage
  ): Promise<void> {
    if (this.mode === 'ram' || typeof indexedDB === 'undefined') {
      return;
    }

    const sanitized = toPersisted(message);
    const encrypted = await encryptPayload(storageKey, sanitized);
    const record: EncryptedVaultRecord = {
      id: message.id,
      roomHash,
      timestamp: message.timestamp,
      iv: encrypted.iv,
      ciphertext: encrypted.ciphertext,
    };

    const db = await this.getDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Lỗi ghi kho mã hóa'));
    });
  }

  public async loadMessages(roomHash: string, storageKey: CryptoKey): Promise<PersistedChatMessage[]> {
    if (this.mode === 'ram' || typeof indexedDB === 'undefined') {
      return [];
    }

    const db = await this.getDb();
    const records = await new Promise<EncryptedVaultRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const index = tx.objectStore(STORE_NAME).index('by_roomHash');
      const req = index.getAll(roomHash);
      req.onsuccess = () => resolve((req.result as EncryptedVaultRecord[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error('Lỗi đọc kho mã hóa'));
    });

    const now = Date.now();
    const results: PersistedChatMessage[] = [];
    const expiredIds: string[] = [];

    for (const record of records) {
      try {
        const msg = await decryptPayload<PersistedChatMessage>(
          storageKey,
          record.iv,
          record.ciphertext
        );
        if (msg.expiresAt && msg.expiresAt <= now) {
          expiredIds.push(record.id);
        } else {
          results.push(msg);
        }
      } catch {
        // Ignore corrupted or wrong-key records cleanly.
      }
    }

    if (expiredIds.length > 0) {
      await Promise.all(expiredIds.map((id) => this.deleteMessage(id)));
    }

    results.sort((a, b) => a.timestamp - b.timestamp);
    return results;
  }

  public async deleteMessage(id: string): Promise<void> {
    if (this.mode === 'ram' || typeof indexedDB === 'undefined') {
      return;
    }
    const db = await this.getDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Lỗi xóa tin nhắn'));
    });
  }

  public async wipeAll(): Promise<void> {
    if (this.dbPromise) {
      try {
        const db = await this.dbPromise;
        db.close();
      } catch {
        // Ignore close errors.
      }
      this.dbPromise = null;
    }

    if (typeof indexedDB === 'undefined') {
      return;
    }

    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  }

  public close(): void {
    if (this.dbPromise) {
      this.dbPromise
        .then((db) => db.close())
        .catch(() => {});
      this.dbPromise = null;
    }
  }

  private getDb(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = openVaultDatabase();
    }
    return this.dbPromise;
  }
}
