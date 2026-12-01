/*
 * Encryption for drafts kept on this computer (rule 17, D-041). AES-256-GCM with a fresh random
 * IV for every write. The slot ("user:kind:record") is the additional authenticated data, so an
 * entry copied into another slot fails to open instead of showing up under the wrong patient.
 * The key comes from the server and is imported non-extractable: page code can use it but never
 * read it back, and it is never written to disk.
 */

export interface Sealed {
  iv: Uint8Array<ArrayBuffer>;
  data: Uint8Array<ArrayBuffer>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** WebCrypto is only there in a secure context (https, or localhost). */
export const cryptoAvailable = () => typeof crypto !== "undefined" && typeof crypto.subtle?.encrypt === "function";

export function importDraftKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function seal(key: CryptoKey, slot: string, value: unknown): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(slot) },
    key,
    encoder.encode(JSON.stringify(value)),
  );
  return { iv, data: new Uint8Array(data) };
}

/**
 * The value, or null when it can't be opened: another key (signed out, expired, another user),
 * another slot, or tampered with. Callers drop such entries; there's nothing to recover.
 */
export async function open<T>(key: CryptoKey, slot: string, sealed: Sealed): Promise<T | null> {
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: sealed.iv, additionalData: encoder.encode(slot) },
      key,
      sealed.data,
    );
    return JSON.parse(decoder.decode(plain)) as T;
  } catch {
    return null;
  }
}
