/**
 * Playwright's web server: throwaway PostgreSQL + migrations + synthetic e2e accounts, then the
 * production build (`next start`). Run with `tsx --conditions=react-server` (see playwright.config.ts).
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { connectionUrl, ensureDatabase, ensureRoles, runPrisma, startCluster } from "../db/cluster";
import { freePort } from "../db/free-port";
import {
  E2E_CONFLICT_PATIENT,
  E2E_DOCTOR_PATIENT,
  E2E_LOCAL_CHOICE_PATIENT,
  E2E_LOCAL_DRAFT_PATIENT,
  E2E_IDLE_SECONDS,
  E2E_PASSWORD,
  E2E_NURSE_PATIENT,
  E2E_PATIENT,
  E2E_RECOVERY_CODES,
  E2E_TOTP_SECRET,
  E2E_USERS,
} from "../../tests/e2e/fixtures";

const port = Number(process.env.E2E_PORT ?? 3100);
const secret = () => randomBytes(18).toString("base64url");
const passwords = { ownerPassword: secret(), appPassword: secret() };
const dataDir = await mkdtemp(path.join(tmpdir(), "hms-e2e-"));
const pgPort = await freePort();
const cluster = await startCluster({ dataDir, port: pgPort, superuserPassword: secret(), persistent: false, quiet: true });

await ensureRoles(cluster, passwords);
await ensureDatabase(cluster, "hms_e2e");
await runPrisma(["migrate", "deploy"], connectionUrl(pgPort, "hms_owner", passwords.ownerPassword, "hms_e2e"), true);

const appEnv = {
  DATABASE_URL: connectionUrl(pgPort, "hms_app", passwords.appPassword, "hms_e2e"),
  APP_ORIGIN: `http://localhost:${port}`,
  HOSPITAL_NAME: "E2E Hospital",
  AUTH_HMAC_KEY: randomBytes(32).toString("base64"),
  MFA_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  MFA_ENCRYPTION_KEY_VERSION: "1",
  LOCAL_DRAFT_KEY: randomBytes(32).toString("base64"),
  SESSION_IDLE_SECONDS_OVERRIDE: String(E2E_IDLE_SECONDS),
  // Required in production; no proxy here, so requests carry no X-Forwarded-For and IP is null.
  TRUST_PROXY_HEADERS: "true",
  // The server probes itself: e2e has no internet dependency, and "Online" is shown.
  INTERNET_PROBE_URL: `http://localhost:${port}/api/ping`,
  HMS_COMPONENT_GALLERY: "true",
  NEXT_TELEMETRY_DISABLED: "1",
};
Object.assign(process.env, appEnv);

// Imported after the environment is set: these modules read it.
const { Secret } = await import("otpauth");
const { createDb } = await import("@/server/db/client");
const { withTransaction } = await import("@/server/db/tx");
const { insertUser } = await import("@/server/services/users/shared");
const { authHmacKey, mfaEncryptionKey } = await import("@/server/auth/keys");
const { encryptSecret } = await import("@/server/auth/mfa-crypto");
const { hashRecoveryCode, normalizeRecoveryCode } = await import("@/server/auth/recovery-codes");
const { uuidv7 } = await import("@/lib/ids");
const { registerPatient } = await import("@/server/services/patients/register");
const { addToQueue } = await import("@/server/services/queue/queue");
const { openVisit, sendToDoctor } = await import("@/server/services/clinical/visits");
const { recordVitals } = await import("@/server/services/clinical/vitals");

const db = createDb(appEnv.DATABASE_URL);
const totpSecret = Buffer.from(Secret.fromBase32(E2E_TOTP_SECRET).bytes);
const userIds = new Map<string, string>();
for (const user of Object.values(E2E_USERS)) {
  await withTransaction(db, async (tx) => {
    const userId = await insertUser(
      tx,
      {
        staffId: user.staffId,
        email: null,
        displayName: user.displayName,
        roles: [user.role, ...("extraRoles" in user ? user.extraRoles : [])],
        password: E2E_PASSWORD,
        mustChangePassword: false,
      },
      new Date(),
    );
    userIds.set(user.staffId, userId);
    if (!user.enrolled) return;
    const { key, version } = mfaEncryptionKey();
    const encrypted = encryptSecret(key, version, userId, totpSecret);
    const mfaId = uuidv7();
    await tx.mfaSecret.create({
      data: {
        id: mfaId,
        userId,
        status: "active",
        secretCiphertext: encrypted.ciphertext,
        secretIv: encrypted.iv,
        keyVersion: version,
        confirmedAt: new Date(),
      },
    });
    await tx.recoveryCode.createMany({
      data: E2E_RECOVERY_CODES.map((code) => ({
        id: uuidv7(),
        userId,
        mfaSecretId: mfaId,
        codeHash: hashRecoveryCode(authHmacKey(), userId, normalizeRecoveryCode(code)),
      })),
    });
  });
}

// Synthetic patients, registered through the real services as the front desk account.
const frontDeskCtx = () => ({
  actor: { kind: "user" as const, userId: userIds.get(E2E_USERS.frontDesk.staffId)!, role: "front_desk" as const, sessionId: uuidv7() },
  requestId: "e2e-seed",
  ip: null,
  deviceId: null,
});

async function seedPatient(patient: { surname: string; firstName: string; dateOfBirth: string }, sex: "female" | "male") {
  const registration = await registerPatient(
    frontDeskCtx(),
    {
      id: uuidv7(),
      surname: patient.surname,
      firstName: patient.firstName,
      otherNames: null,
      sex,
      birth: { kind: "exact", date: patient.dateOfBirth },
      phone: null,
      address: null,
      legacyCardNumber: null,
      nextOfKin: null,
      priorityFolder: false,
      consentConfirmed: true,
      acknowledgedDuplicateIds: [],
    },
    db,
  );
  if (!registration.ok) throw new Error(`e2e seed: patient registration failed (${registration.reasonCode})`);
  return registration.value.patientId;
}

await seedPatient(E2E_PATIENT, "female");
// The nurse test starts this patient's visit from today's queue.
const queued = await addToQueue(frontDeskCtx(), { id: uuidv7(), patientId: await seedPatient(E2E_NURSE_PATIENT, "male") }, db);
if (!queued.ok) throw new Error(`e2e seed: queueing failed (${queued.reasonCode})`);

// The doctor test sees this patient after a nurse has recorded vitals and sent them on.
const nurseCtx = () => ({
  actor: { kind: "user" as const, userId: userIds.get(E2E_USERS.nurseKeyboard.staffId)!, role: "nurse" as const, sessionId: uuidv7() },
  requestId: "e2e-seed",
  ip: null,
  deviceId: null,
});
const expectOk = <T,>(outcome: { ok: true; value: T } | { ok: false; reasonCode: string }, what: string): T => {
  if (!outcome.ok) throw new Error(`e2e seed: ${what} failed (${outcome.reasonCode})`);
  return outcome.value;
};
const doctorPatientId = await seedPatient(E2E_DOCTOR_PATIENT, "female");
expectOk(await addToQueue(frontDeskCtx(), { id: uuidv7(), patientId: doctorPatientId }, db), "queueing");
const doctorVisit = expectOk(
  await openVisit(nurseCtx(), { id: uuidv7(), patientId: doctorPatientId, visitType: "outpatient" }, db),
  "opening a visit",
);
const noMeasurements = {
  temperatureC: null,
  pulseBpm: null,
  respRate: null,
  bpSystolic: null,
  bpDiastolic: null,
  spo2Pct: null,
  weightKg: null,
  heightCm: null,
  note: null,
};
expectOk(
  await recordVitals(
    nurseCtx(),
    {
      id: uuidv7(),
      visitId: doctorVisit.visitId,
      patientId: doctorPatientId,
      measurements: { ...noMeasurements, temperatureC: 38.4, pulseBpm: 96 },
    },
    db,
  ),
  "recording vitals",
);
expectOk(await sendToDoctor(nurseCtx(), { visitId: doctorVisit.visitId, patientId: doctorPatientId }, db), "sending to doctor");

// Two doctors write notes on this patient's open visit at the same time.
const conflictPatientId = await seedPatient(E2E_CONFLICT_PATIENT, "female");
expectOk(
  await openVisit(nurseCtx(), { id: uuidv7(), patientId: conflictPatientId, visitType: "outpatient" }, db),
  "opening a visit",
);

// A doctor's note typed while the server is unreachable, kept on the computer (D-041).
const localDraftPatientId = await seedPatient(E2E_LOCAL_DRAFT_PATIENT, "male");
expectOk(
  await openVisit(nurseCtx(), { id: uuidv7(), patientId: localDraftPatientId, visitType: "outpatient" }, db),
  "opening a visit",
);
const localChoicePatientId = await seedPatient(E2E_LOCAL_CHOICE_PATIENT, "female");
expectOk(
  await openVisit(nurseCtx(), { id: uuidv7(), patientId: localChoicePatientId, visitType: "outpatient" }, db),
  "opening a visit",
);
await db.$disconnect();

const next = spawn(path.resolve("node_modules/.bin/next"), ["start", "-p", String(port)], {
  env: { ...process.env, ...appEnv },
  stdio: "inherit",
});

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  next.kill("SIGTERM");
  await cluster.stop();
  await rm(dataDir, { recursive: true, force: true });
  process.exit(0);
}
next.on("exit", () => void shutdown());
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
