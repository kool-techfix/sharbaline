import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { uuidv7 } from "@/lib/ids";
import { hashSessionToken, newSessionToken } from "@/server/auth/tokens";
import { ForbiddenError, ValidationError } from "@/server/kernel/errors";
import { ROLES } from "@/server/permissions/roles";
import { getLocalDraftKey, LOCAL_DRAFT_KEY_TTL_MS } from "@/server/services/auth/local-draft-key";
import { changePassword, logout } from "@/server/services/auth/session";
import { disableUser, revokeUserSessionsService } from "@/server/services/users/admin";
import { anonymousContext, userContext } from "../helpers/context";
import { auditFor, makeUser } from "../helpers/auth";
import { createTestDatabase, type TestDatabase } from "../helpers/db";

/*
 * Keys for encrypted local drafts (D-013, D-041): one per user and device, derived from a salt
 * the server keeps; deleting the salt destroys the key.
 */

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
});
afterAll(async () => t.drop());
afterEach(() => vi.useRealTimers());

/** An active session row for a user on a device, as sign-in would leave it. */
async function sessionFor(
  userId: string,
  deviceId: string | null = uuidv7(),
  stage: "active" | "password_change_required" = "active",
) {
  if (deviceId) await t.db.device.upsert({ where: { id: deviceId }, create: { id: deviceId }, update: {} });
  const token = newSessionToken();
  const id = uuidv7();
  const now = new Date();
  await t.db.session.create({
    data: {
      id,
      tokenHash: hashSessionToken(token),
      userId,
      deviceId,
      activeRole: "doctor",
      stage,
      stageExpiresAt: stage === "active" ? null : new Date(now.getTime() + 5 * 60 * 1000),
      mfaVerifiedAt: now,
      lastActivityAt: now,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + 12 * 60 * 60 * 1000),
    },
  });
  const ctx = userContext("doctor", { actor: { kind: "user", userId, role: "doctor", sessionId: id }, deviceId });
  return { token, sessionId: id, deviceId, ctx };
}

async function issue(ctx: ReturnType<typeof userContext>) {
  const outcome = await getLocalDraftKey(ctx, {}, t.db);
  if (!outcome.ok) throw new Error(`no key: ${outcome.reasonCode}`);
  return outcome.value;
}

const keyRows = async (userId: string) =>
  (await t.appPool.query("SELECT device_id FROM local_draft_key WHERE user_id = $1 ORDER BY device_id", [userId])).rows.map(
    (row: { device_id: string }) => row.device_id,
  );

describe("getLocalDraftKey", () => {
  it("only doctors get a key (consultation_notes create)", async () => {
    for (const role of ROLES.filter((r) => r !== "doctor")) {
      await expect(getLocalDraftKey(userContext(role), {}, t.db)).rejects.toThrow(ForbiddenError);
    }
  });

  it("rejects any input", async () => {
    const doctor = await makeUser(t, { roles: ["doctor"] });
    const { ctx } = await sessionFor(doctor.id);
    await expect(getLocalDraftKey(ctx, { deviceId: uuidv7() }, t.db)).rejects.toThrow(ValidationError);
  });

  it("gives the same key to the same user and device, and a different one elsewhere", async () => {
    const doctor = await makeUser(t, { roles: ["doctor"] });
    const other = await makeUser(t, { roles: ["doctor"] });
    const first = await sessionFor(doctor.id);
    const again = await sessionFor(doctor.id, first.deviceId);
    const otherDevice = await sessionFor(doctor.id);
    const otherUser = await sessionFor(other.id, first.deviceId);

    const a = await issue(first.ctx);
    expect(Buffer.from(a.key, "base64")).toHaveLength(32);
    expect((await issue(again.ctx)).key).toBe(a.key);
    expect((await issue(otherDevice.ctx)).key).not.toBe(a.key);
    expect((await issue(otherUser.ctx)).key).not.toBe(a.key);
  });

  it("uses the device recorded on the session, not the one the request claims", async () => {
    const doctor = await makeUser(t, { roles: ["doctor"] });
    const real = await sessionFor(doctor.id);
    const claimed = { ...real.ctx, deviceId: uuidv7() };
    expect((await issue(claimed)).key).toBe((await issue(real.ctx)).key);
    expect(await keyRows(doctor.id)).toEqual([real.deviceId]);
  });

  it("refuses a session with no device, or one that isn't the caller's", async () => {
    const doctor = await makeUser(t, { roles: ["doctor"] });
    const { ctx } = await sessionFor(doctor.id, null);
    expect(await getLocalDraftKey(ctx, {}, t.db)).toMatchObject({ ok: false, reasonCode: "no_device" });
    const stranger = await sessionFor((await makeUser(t, { roles: ["doctor"] })).id);
    const borrowed = userContext("doctor", { actor: { ...stranger.ctx.actor, userId: doctor.id } as never });
    expect(await getLocalDraftKey(borrowed, {}, t.db)).toMatchObject({ ok: false, reasonCode: "no_device" });
  });

  it("slides the expiry forward, and gives a new key once it has expired", async () => {
    const doctor = await makeUser(t, { roles: ["doctor"] });
    const { ctx } = await sessionFor(doctor.id);
    const first = await issue(ctx);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + LOCAL_DRAFT_KEY_TTL_MS - 60_000);
    const slid = await issue(ctx);
    expect(slid.key).toBe(first.key);
    expect(slid.expiresAt.getTime()).toBeGreaterThan(first.expiresAt.getTime());
    vi.setSystemTime(Date.now() + LOCAL_DRAFT_KEY_TTL_MS + 1);
    expect((await issue(ctx)).key).not.toBe(first.key);
  });

  it("audits each issue without the key", async () => {
    const doctor = await makeUser(t, { roles: ["doctor"] });
    const { ctx } = await sessionFor(doctor.id);
    const { key } = await issue(ctx);
    const second = { ...ctx, requestId: `req-${uuidv7()}` };
    await issue(second);
    const [entry] = await auditFor(t, ctx.requestId);
    expect(entry).toMatchObject({
      action: "auth.local_draft_key",
      outcome: "success",
      actor_user_id: doctor.id,
      metadata: { renewed: true },
    });
    expect((await auditFor(t, second.requestId))[0]?.metadata).toEqual({ renewed: false });
    expect(JSON.stringify(entry)).not.toContain(key);
  });
});

describe("destroying local-draft keys", () => {
  it("sign-out destroys that device's key only", async () => {
    const doctor = await makeUser(t, { roles: ["doctor"] });
    const here = await sessionFor(doctor.id);
    const there = await sessionFor(doctor.id);
    const before = await issue(here.ctx);
    await issue(there.ctx);
    await logout(anonymousContext(), { token: here.token }, t.db);
    expect(await keyRows(doctor.id)).toEqual([there.deviceId]);
    // Signing in again on the same device gives a new key: the old local copies stay unreadable.
    const back = await sessionFor(doctor.id, here.deviceId);
    expect((await issue(back.ctx)).key).not.toBe(before.key);
  });

  it("disabling the account or revoking its sessions destroys every device's key (remote wipe)", async () => {
    for (const service of [disableUser, revokeUserSessionsService]) {
      const doctor = await makeUser(t, { roles: ["doctor"] });
      await issue((await sessionFor(doctor.id)).ctx);
      await issue((await sessionFor(doctor.id)).ctx);
      const outcome = await service(userContext("admin"), { userId: doctor.id }, t.db);
      expect(outcome.ok).toBe(true);
      expect(await keyRows(doctor.id)).toEqual([]);
    }
  });

  it("changing a temporary password keeps only the current device's key", async () => {
    const doctor = await makeUser(t, { roles: ["doctor"], mustChangePassword: true });
    const kept = await sessionFor(doctor.id);
    await issue(kept.ctx);
    await issue((await sessionFor(doctor.id)).ctx);
    // A new sign-in on the kept device, at the change-password step.
    const here = await sessionFor(doctor.id, kept.deviceId, "password_change_required");
    const outcome = await changePassword(
      anonymousContext(),
      { token: here.token, newPassword: "a brand new passphrase 42" },
      t.db,
    );
    expect(outcome.ok).toBe(true);
    expect(await keyRows(doctor.id)).toEqual([here.deviceId]);
  });
});
