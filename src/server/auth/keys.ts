import "server-only";
import { hkdfSync } from "node:crypto";
import { serverEnv } from "@/server/config/env";

/** Decoded secrets. Env validation already checked their lengths. */
export function authHmacKey(): Buffer {
  return Buffer.from(serverEnv().AUTH_HMAC_KEY, "base64");
}

export function mfaEncryptionKey(): { key: Buffer; version: number } {
  const env = serverEnv();
  return { key: Buffer.from(env.MFA_ENCRYPTION_KEY, "base64"), version: env.MFA_ENCRYPTION_KEY_VERSION };
}

export function totpIssuer(): string {
  const env = serverEnv();
  return env.TOTP_ISSUER ?? `HMS · ${env.HOSPITAL_NAME}`.slice(0, 60);
}

/**
 * The key for one user's encrypted local drafts on one device (D-041). Derived, never stored:
 * the database row holds only the random salt, so deleting it destroys the key.
 */
export function localDraftKey(salt: Uint8Array, userId: string, deviceId: string): Buffer {
  const secret = Buffer.from(serverEnv().LOCAL_DRAFT_KEY, "base64");
  return Buffer.from(hkdfSync("sha256", secret, salt, `hms-local-draft-v1|${userId}|${deviceId}`, 32));
}
