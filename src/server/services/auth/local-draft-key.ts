import "server-only";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { localDraftKey } from "@/server/auth/keys";
import { defineService } from "@/server/kernel/define-service";
import { fail, ok, type Outcome } from "@/server/kernel/outcome";

/** How long a device's key lives after it was last handed out (D-041). */
export const LOCAL_DRAFT_KEY_TTL_MS = 24 * 60 * 60 * 1000;

export interface IssuedLocalDraftKey {
  /** 32 raw key bytes, base64. Never logged or audited. */
  key: string;
  /** Whose key: the browser files its drafts under this (opaque) id. */
  userId: string;
  expiresAt: Date;
}

/**
 * Hand the browser the key for its encrypted local drafts (D-013, D-041). One key per user and
 * device: the device is the one recorded on the session at sign-in, not whatever cookie this
 * request carries. The key is derived from a server secret and a random salt in the database;
 * deleting the salt (sign-out, disable, revoke) or letting it expire destroys the key, and a
 * new salt means a new key, so what the device held under the old one can't be read.
 *
 * Doctor only for now (note drafts); lab gets it with result drafts (M4).
 */
export const getLocalDraftKey = defineService({
  action: "auth.local_draft_key",
  input: z.object({}).strict(),
  permission: { resource: "consultation_notes", action: "create" },
  async run({ tx, ctx }): Promise<Outcome<IssuedLocalDraftKey & { renewed: boolean }>> {
    if (ctx.actor.kind !== "user") return fail("no_session", "errors.unexpected");
    const { userId, sessionId } = ctx.actor;
    const session = await tx.session.findUnique({ where: { id: sessionId }, select: { userId: true, deviceId: true } });
    if (!session || session.userId !== userId || !session.deviceId) return fail("no_device", "errors.unexpected");
    const deviceId = session.deviceId;

    const now = new Date();
    const expiresAt = new Date(now.getTime() + LOCAL_DRAFT_KEY_TTL_MS);
    // One statement, so two tabs asking at once agree on the salt. An expired row gets a new
    // salt (a new key); otherwise the expiry slides forward.
    const rows = await tx.$queryRaw<{ salt: Uint8Array; renewed: boolean }[]>`
      INSERT INTO local_draft_key (user_id, device_id, salt, created_at, last_issued_at, expires_at)
      VALUES (${userId}::uuid, ${deviceId}::uuid, ${randomBytes(32)}, ${now}, ${now}, ${expiresAt})
      ON CONFLICT (user_id, device_id) DO UPDATE SET
        salt = CASE WHEN local_draft_key.expires_at <= EXCLUDED.last_issued_at THEN EXCLUDED.salt ELSE local_draft_key.salt END,
        created_at = CASE WHEN local_draft_key.expires_at <= EXCLUDED.last_issued_at THEN EXCLUDED.last_issued_at ELSE local_draft_key.created_at END,
        last_issued_at = EXCLUDED.last_issued_at,
        expires_at = EXCLUDED.expires_at
      RETURNING salt, (created_at = last_issued_at) AS renewed`;
    const row = rows[0];
    if (!row) throw new Error("local_draft_key upsert returned no row");
    const key = localDraftKey(row.salt, userId, deviceId).toString("base64");
    return ok({ key, userId, expiresAt, renewed: row.renewed });
  },
  audit: {
    resourceType: "local_draft_key",
    // Never the key. "renewed" is true when this device got a new key (first use or expired).
    metadata: (_input, value) => ({ renewed: value?.renewed ?? null }),
  },
});
