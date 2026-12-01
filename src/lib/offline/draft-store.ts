import { open, seal, type Sealed } from "./crypto";

/*
 * Encrypted drafts on this computer (D-013, D-041). One entry per user, kind and record; only
 * opaque ids are stored in the clear, everything typed is sealed. An entry exists only while
 * typing hasn't reached the server: the editor removes it once the server confirms. Entries
 * expire a day after they were written, and sign-out deletes the whole database.
 */

/** How long an entry is kept after its last write. Matches the server key's lifetime. */
export const LOCAL_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export type DraftKind = "note";

export interface StoredEntry extends Sealed {
  /** `${userId}:${kind}:${recordId}`, all opaque ids. */
  slot: string;
  userId: string;
  /** Epoch ms. */
  expiresAt: number;
}

/** Where entries live: IndexedDB in the browser, a Map in tests. */
export interface EntryStorage {
  get(slot: string): Promise<StoredEntry | undefined>;
  put(entry: StoredEntry): Promise<void>;
  delete(slot: string): Promise<void>;
  all(): Promise<StoredEntry[]>;
}

export const slotFor = (userId: string, kind: DraftKind, recordId: string) => `${userId}:${kind}:${recordId}`;

export class LocalDraftStore {
  constructor(
    private readonly storage: EntryStorage,
    private readonly key: CryptoKey,
    private readonly userId: string,
    private readonly now: () => number = Date.now,
  ) {}

  async save(kind: DraftKind, recordId: string, value: unknown): Promise<void> {
    const slot = slotFor(this.userId, kind, recordId);
    const sealed = await seal(this.key, slot, value);
    await this.storage.put({ slot, userId: this.userId, expiresAt: this.now() + LOCAL_DRAFT_TTL_MS, ...sealed });
  }

  /** The stored value, or null. An entry that has expired or can't be opened is deleted. */
  async load<T>(kind: DraftKind, recordId: string): Promise<T | null> {
    const slot = slotFor(this.userId, kind, recordId);
    const entry = await this.storage.get(slot);
    if (!entry) return null;
    const value = entry.expiresAt > this.now() ? await open<T>(this.key, slot, entry) : null;
    if (value === null) await this.storage.delete(slot);
    return value;
  }

  remove(kind: DraftKind, recordId: string): Promise<void> {
    return this.storage.delete(slotFor(this.userId, kind, recordId));
  }

  /** Drop every expired entry, whoever wrote it: nobody can use it any more. */
  async purgeExpired(): Promise<void> {
    const now = this.now();
    for (const entry of await this.storage.all()) {
      if (entry.expiresAt <= now) await this.storage.delete(entry.slot);
    }
  }
}

/** Entries this user still has on this computer that haven't reached the server. */
export async function countUnsent(storage: EntryStorage, userId: string, now = Date.now()): Promise<number> {
  return (await storage.all()).filter((entry) => entry.userId === userId && entry.expiresAt > now).length;
}

export function memoryStorage(): EntryStorage & { entries: Map<string, StoredEntry> } {
  const entries = new Map<string, StoredEntry>();
  return {
    entries,
    get: async (slot) => entries.get(slot),
    put: async (entry) => void entries.set(entry.slot, entry),
    delete: async (slot) => void entries.delete(slot),
    all: async () => [...entries.values()],
  };
}

const DB_NAME = "hms-local-drafts";
const STORE = "drafts";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let database: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "slot" });
    req.onsuccess = () => {
      const db = req.result;
      // Another tab is wiping the database (sign-out): let it.
      db.onversionchange = () => {
        db.close();
        database = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  }).catch((error: unknown) => {
    database = null;
    throw error;
  });
  return database;
}

/** IndexedDB storage, or null where there is none (private windows in some browsers). */
export function indexedDbStorage(): EntryStorage | null {
  if (typeof indexedDB === "undefined") return null;
  const run = async <T>(mode: IDBTransactionMode, body: (store: IDBObjectStore) => IDBRequest<T>) => {
    const db = await openDatabase();
    return request(body(db.transaction(STORE, mode).objectStore(STORE)));
  };
  return {
    get: (slot) => run("readonly", (store) => store.get(slot) as IDBRequest<StoredEntry | undefined>),
    put: async (entry) => void (await run("readwrite", (store) => store.put(entry))),
    delete: async (slot) => void (await run("readwrite", (store) => store.delete(slot))),
    all: () => run("readonly", (store) => store.getAll() as IDBRequest<StoredEntry[]>),
  };
}

/**
 * Delete every local draft on this computer (sign-out). The server has already destroyed the
 * key, so this only frees the space; it must never block signing out.
 */
export async function wipeLocalDrafts(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const current = database;
  database = null;
  if (current) (await current.catch(() => null))?.close();
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}
