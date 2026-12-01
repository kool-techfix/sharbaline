import { base64ToBytes, cryptoAvailable, importDraftKey } from "./crypto";
import { indexedDbStorage, LocalDraftStore } from "./draft-store";

/*
 * The key for this computer's local drafts lives in this tab's memory only (D-041): fetched
 * from the server once, imported non-extractable, dropped on idle lock and sign-out. Nothing
 * that could open the drafts is ever written to disk.
 */

export type FetchDraftKey = () => Promise<{ key: string; userId: string } | null>;

let cached: Promise<LocalDraftStore | null> | null = null;

/**
 * The local draft store, or null where it can't work (no WebCrypto or IndexedDB, or the server
 * gave no key). Null means the editor falls back to saving on the server only.
 */
export function localDraftStore(fetchKey: FetchDraftKey): Promise<LocalDraftStore | null> {
  if (cached) return cached;
  const storage = indexedDbStorage();
  if (!storage || !cryptoAvailable()) return Promise.resolve(null);
  const attempt = (async () => {
    const issued = await fetchKey();
    if (!issued) return null;
    const store = new LocalDraftStore(storage, await importDraftKey(base64ToBytes(issued.key)), issued.userId);
    void store.purgeExpired().catch(() => undefined);
    return store;
  })().catch(() => null);
  cached = attempt;
  // Only a working store is kept; a failure is tried again next time.
  void attempt.then((store) => {
    if (!store && cached === attempt) cached = null;
  });
  return attempt;
}

/** Forget the key (idle lock, sign-out). The next editor asks the server again. */
export function forgetDraftKey(): void {
  cached = null;
}
