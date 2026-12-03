import { uuidv7 } from "@/lib/ids";
import type { Permission } from "@/server/permissions/matrix";
import type { TestDatabase } from "../integration/helpers/db";
import { makeUser } from "../integration/helpers/auth";
import { userContext } from "../integration/helpers/context";
import { makePatient, patientInput } from "../integration/helpers/patients";
import { startBreakGlass } from "@/server/services/break-glass/break-glass";
import { recordAllergy } from "@/server/services/clinical/allergies";
import { openVisit } from "@/server/services/clinical/visits";
import { recordVitals } from "@/server/services/clinical/vitals";
import { addToQueue } from "@/server/services/queue/queue";
import { startStockTake } from "@/server/services/pharmacy/stock-take";
import { expiredBatch, flaggedAdjustment, makeDrug, receive } from "../integration/helpers/pharmacy";

/**
 * The expected permission and a valid input for every PROTECTED service, keyed by its audit
 * action. The permission-matrix
 * suite calls each service once per role with this input: roles the matrix denies must get
 * ForbiddenError, roles it allows must get past the permission check.
 *
 * Adding a protected service? Add its fixture here. The suite fails until you do, so no
 * service can ship without its role × action test (CLAUDE.md rule 6).
 */
export interface Fixture {
  /** The permission this service must declare. Changing a service's permission fails here. */
  permission: Permission;
  input: (t: TestDatabase) => Promise<unknown>;
}

const anotherUser = async (t: TestDatabase) => ({ userId: (await makeUser(t, { roles: ["nurse"] })).id });
const readUsers: Permission = { resource: "users", action: "read" };
const createUsers: Permission = { resource: "users", action: "create" };
const updateUsers: Permission = { resource: "users", action: "update" };
const createDemographics: Permission = { resource: "patient_demographics", action: "create" };
const readDemographics: Permission = { resource: "patient_demographics", action: "read" };
const updateDemographics: Permission = { resource: "patient_demographics", action: "update" };
const aPatient = async (t: TestDatabase) => ({ patientId: (await makePatient(t)).id });
const queuedEntry = async (t: TestDatabase) => {
  const id = uuidv7();
  await addToQueue(userContext("front_desk"), { id, patientId: (await makePatient(t)).id }, t.db);
  return { entryId: id };
};
/** A break-glass event opened by some other admin. */
const anEvent = async (t: TestDatabase) => {
  const id = uuidv7();
  const outcome = await startBreakGlass(
    userContext("admin"),
    { id, ...(await aPatient(t)), reasonCategory: "emergency_care", reasonDetails: "Synthetic matrix test reason" },
    t.db,
  );
  if (!outcome.ok) throw new Error("fixture: break-glass did not start");
  return id;
};
/** An open visit for a new patient, opened by a nurse. */
const anOpenVisit = async (t: TestDatabase) => {
  const { patientId } = await aPatient(t);
  const visitId = uuidv7();
  const outcome = await openVisit(userContext("nurse"), { id: visitId, patientId, visitType: "outpatient" }, t.db);
  if (!outcome.ok) throw new Error("fixture: visit did not open");
  return { visitId, patientId };
};
const aVitalsRow = async (t: TestDatabase) => {
  const visit = await anOpenVisit(t);
  const id = uuidv7();
  const outcome = await recordVitals(userContext("nurse"), { id, ...visit, measurements: { pulseBpm: 80 } }, t.db);
  if (!outcome.ok) throw new Error("fixture: vitals not recorded");
  return { patientId: visit.patientId, supersedesId: id };
};
const anAllergy = async (t: TestDatabase) => {
  const { patientId } = await aPatient(t);
  const id = uuidv7();
  const outcome = await recordAllergy(userContext("nurse"), { id, patientId, kind: "allergy", allergen: "Penicillin" }, t.db);
  if (!outcome.ok) throw new Error("fixture: allergy not recorded");
  return { patientId, supersedesId: id };
};
/** A drug with one batch of 20 units. */
const aBatch = async (t: TestDatabase) => {
  const drugId = await makeDrug(t);
  return { drugId, ...(await receive(t, drugId, 20)) };
};
/** The open stock take (started if there is none). */
const openStockTake = async (t: TestDatabase) => {
  const outcome = await startStockTake(userContext("pharmacist"), { id: uuidv7() }, t.db);
  if (!outcome.ok) throw new Error("fixture: stock take did not start");
  return outcome.value.stockTakeId;
};
const groupInput = async () => ({ id: uuidv7(), name: `Matrix group ${uuidv7().slice(-12)}` });
const drugFields = () => ({
  genericName: `Matrixamol ${uuidv7().slice(-12)}`,
  strength: "250 mg",
  form: "tablet",
  dispensingUnit: "tablet",
  lowStockThreshold: 5,
});
const readStock: Permission = { resource: "stock", action: "read" };
const noteFields = { presentingComplaint: "Synthetic fever for two days", history: null, examination: null, diagnosisText: null, plan: null };
const newAccount = async () => ({
  id: uuidv7(),
  staffId: `pm.${uuidv7().slice(-12)}`,
  displayName: "Matrix Test",
  email: null,
  roles: ["nurse"],
});

export const FIXTURES: Record<string, Fixture> = {
  "auth.session_revoke": { permission: updateUsers, input: anotherUser },
  "users.disable": { permission: updateUsers, input: anotherUser },
  "users.issue_temporary_password": { permission: updateUsers, input: anotherUser },
  "users.unlock_account": { permission: updateUsers, input: anotherUser },
  "users.reset_mfa": { permission: updateUsers, input: anotherUser },
  "users.list": { permission: readUsers, input: async () => ({}) },
  "users.view": { permission: readUsers, input: anotherUser },
  "users.create": { permission: createUsers, input: newAccount },
  "users.update_details": {
    permission: updateUsers,
    input: async (t) => ({ ...(await anotherUser(t)), displayName: "Renamed", email: null }),
  },
  "users.update_roles": {
    permission: updateUsers,
    input: async (t) => ({ ...(await anotherUser(t)), roles: ["lab"] }),
  },
  "users.enable": { permission: updateUsers, input: anotherUser },
  "patients.register": { permission: createDemographics, input: async () => patientInput() },
  "patients.duplicate_check": {
    permission: createDemographics,
    input: async () => {
      const { surname, firstName, birth, phone } = patientInput();
      return { surname, firstName, birth, phone };
    },
  },
  "patients.search": { permission: readDemographics, input: async () => ({ query: "Synthetic" }) },
  "patients.view": { permission: readDemographics, input: aPatient },
  "patients.update": {
    permission: updateDemographics,
    input: async (t) => {
      const { id, input } = await makePatient(t);
      const { rows } = await t.appPool.query("SELECT updated_at FROM patient WHERE id = $1", [id]);
      const { id: _id, consentConfirmed: _c, acknowledgedDuplicateIds: _a, ...details } = input;
      void _id;
      void _c;
      void _a;
      return {
        ...details,
        patientId: id,
        expectedUpdatedAt: (rows[0].updated_at as Date).toISOString(),
        paperFolderStatus: "partial",
      };
    },
  },
  "queue.add": { permission: { resource: "queue", action: "create" }, input: async (t) => ({ id: uuidv7(), ...(await aPatient(t)) }) },
  "queue.view": { permission: { resource: "queue", action: "read" }, input: async () => ({}) },
  "queue.mark_left": { permission: { resource: "queue", action: "update" }, input: queuedEntry },
  "visits.open": {
    permission: { resource: "visits", action: "create" },
    input: async (t) => ({ id: uuidv7(), ...(await aPatient(t)), visitType: "outpatient" }),
  },
  "visits.send_to_doctor": { permission: { resource: "visits", action: "update" }, input: anOpenVisit },
  "visits.take": { permission: { resource: "consultation_notes", action: "create" }, input: anOpenVisit },
  "visits.close": { permission: { resource: "consultation_notes", action: "create" }, input: anOpenVisit },
  "vitals.record": {
    permission: { resource: "vitals", action: "create" },
    input: async (t) => ({ id: uuidv7(), ...(await anOpenVisit(t)), measurements: { temperatureC: 37.2 } }),
  },
  "vitals.correct": {
    permission: { resource: "vitals", action: "correct" },
    input: async (t) => ({ id: uuidv7(), ...(await aVitalsRow(t)), reason: "Wrong patient", measurements: null }),
  },
  "allergies.view": { permission: { resource: "allergies", action: "read" }, input: aPatient },
  "allergies.record": {
    permission: { resource: "allergies", action: "create" },
    input: async (t) => ({ id: uuidv7(), ...(await aPatient(t)), kind: "allergy", allergen: "Sulfa drugs", severity: "moderate" }),
  },
  "allergies.change": {
    permission: { resource: "allergies", action: "correct" },
    input: async (t) => ({ id: uuidv7(), ...(await anAllergy(t)), status: "resolved" }),
  },
  "notes.save": {
    permission: { resource: "consultation_notes", action: "create" },
    input: async (t) => ({ id: uuidv7(), ...(await anOpenVisit(t)), parentVersionId: null, fields: noteFields }),
  },
  "notes.draft_save": {
    permission: { resource: "consultation_notes", action: "update" },
    input: async (t) => ({ ...(await anOpenVisit(t)), baseVersionId: null, fields: noteFields }),
  },
  "auth.local_draft_key": { permission: { resource: "consultation_notes", action: "create" }, input: async () => ({}) },
  "notes.draft_discard": { permission: { resource: "consultation_notes", action: "update" }, input: anOpenVisit },
  "clinical.summary": { permission: { resource: "visits", action: "read" }, input: aPatient },
  "clinical.visit": { permission: { resource: "visits", action: "read" }, input: anOpenVisit },
  "break_glass.start": {
    permission: { resource: "break_glass", action: "create" },
    input: async (t) => ({
      id: uuidv7(),
      ...(await aPatient(t)),
      reasonCategory: "complaint_investigation",
      reasonDetails: "Synthetic matrix test reason",
    }),
  },
  "break_glass.end": {
    permission: { resource: "break_glass", action: "create" },
    input: async (t) => ({ eventId: await anEvent(t) }),
  },
  "break_glass.status": { permission: { resource: "break_glass", action: "read" }, input: aPatient },
  "break_glass.list": { permission: { resource: "break_glass", action: "read" }, input: async () => ({ status: "awaiting" }) },
  "break_glass.review": {
    permission: { resource: "break_glass", action: "review" },
    input: async (t) => ({ id: uuidv7(), eventId: await anEvent(t), outcome: "appropriate", comment: null }),
  },
  "pharmacy.alternative_group.create": { permission: { resource: "stock", action: "create" }, input: groupInput },
  "pharmacy.allergen_group.create": { permission: { resource: "stock", action: "create" }, input: groupInput },
  "pharmacy.drug.create": {
    permission: { resource: "stock", action: "create" },
    input: async () => ({ id: uuidv7(), ...drugFields() }),
  },
  "pharmacy.drug.update": {
    permission: { resource: "stock", action: "update" },
    input: async (t) => ({ drugId: await makeDrug(t), isActive: true, ...drugFields() }),
  },
  "pharmacy.stock.overview": { permission: readStock, input: async () => ({}) },
  "pharmacy.drug.ledger": { permission: readStock, input: async (t) => ({ drugId: await makeDrug(t) }) },
  "pharmacy.stock.receive": {
    permission: { resource: "stock", action: "create" },
    input: async (t) => ({
      id: uuidv7(),
      drugId: await makeDrug(t),
      batchNumber: "MX-001",
      expiryDate: "2099-12-31",
      quantity: 10,
    }),
  },
  "pharmacy.stock.adjust": {
    permission: { resource: "stock_corrections", action: "create" },
    input: async (t) => ({ id: uuidv7(), batchId: (await aBatch(t)).batchId, quantityDelta: -1, reason: "Synthetic: broken" }),
  },
  "pharmacy.stock.write_off_expired": {
    permission: { resource: "stock", action: "update" },
    input: async (t) => ({ id: uuidv7(), batchId: await expiredBatch(t, await makeDrug(t), 5) }),
  },
  "pharmacy.stock_take.start": { permission: { resource: "stock", action: "create" }, input: async () => ({ id: uuidv7() }) },
  "pharmacy.stock_take.count": {
    permission: { resource: "stock", action: "update" },
    input: async (t) => ({ stockTakeId: await openStockTake(t), batchId: (await aBatch(t)).batchId, countedQuantity: 20 }),
  },
  "pharmacy.stock_take.complete": {
    permission: { resource: "stock_corrections", action: "create" },
    input: async (t) => ({ stockTakeId: await openStockTake(t) }),
  },
  "pharmacy.stock_take.current": { permission: readStock, input: async () => ({}) },
  "pharmacy.corrections.list": {
    permission: { resource: "stock_corrections", action: "read" },
    input: async () => ({ status: "awaiting" }),
  },
  "pharmacy.corrections.review": {
    permission: { resource: "stock_corrections", action: "review" },
    input: async (t) => ({ id: uuidv7(), movementId: (await flaggedAdjustment(t)).movementId, outcome: "accepted" }),
  },
};

/**
 * Services that need no role, with why. Listed explicitly so that making a service public is a
 * visible, reviewed change: the suite fails if this list and the code disagree.
 */
export const PUBLIC_SERVICES: Record<string, string> = {
  "auth.login": "signing in establishes identity",
  "auth.mfa_verify": "second sign-in step; the session token is the credential",
  "auth.recovery_code": "second sign-in step; the session token is the credential",
  "auth.mfa_enroll_start": "required enrollment during sign-in",
  "auth.mfa_enroll": "required enrollment during sign-in",
  "auth.password_change": "temporary-password step during sign-in",
  "auth.unlock": "the locked session's token plus password",
  "auth.logout": "ending one's own session",
  "auth.idle_lock": "locking only reduces access",
  "auth.role_switch": "own session, only to a role the account holds",
  "auth.mfa_self_enroll_start": "own account only; needs the session token and the account password",
  "auth.mfa_self_enroll": "own account only; needs a setup started with the password",
  "users.bootstrap_admin": "server-console first admin; refuses once an admin exists",
  "users.recover_admin": "server-console recovery of the only admin; refuses while another active admin exists",
};
