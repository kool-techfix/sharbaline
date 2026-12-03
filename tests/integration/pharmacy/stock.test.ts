/**
 * Pharmacy core (M5a; D-006, D-009, D-042): catalogue, receiving, adjustments and their review,
 * expiry write-offs, stock takes, who sees what, the database guards, concurrency and the
 * ledger invariant (rule 10). All data is synthetic.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { uuidv7 } from "@/lib/ids";
import { ValidationError } from "@/server/kernel/errors";
import { createAllergenGroup, createAlternativeGroup, createDrug, updateDrug } from "@/server/services/pharmacy/catalogue";
import { listCorrections, reviewCorrection } from "@/server/services/pharmacy/corrections";
import { drugLedger, stockOverview, type StockOverview } from "@/server/services/pharmacy/overview";
import { adjustStock, receiveStock, writeOffExpired } from "@/server/services/pharmacy/stock";
import { completeStockTake, countBatch, getOpenStockTake, startStockTake } from "@/server/services/pharmacy/stock-take";
import { auditFor } from "../helpers/auth";
import { userContext } from "../helpers/context";
import { createTestDatabase, type TestDatabase } from "../helpers/db";
import { expiredBatch, flaggedAdjustment, inDays, ledgerDrift, makeDrug, receive } from "../helpers/pharmacy";

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
});
afterAll(async () => t.drop());

const pharmacist = () => userContext("pharmacist");

async function onHand(batchId: string): Promise<number> {
  const { rows } = await t.appPool.query("SELECT quantity_on_hand FROM stock_batch WHERE id = $1", [batchId]);
  return rows[0].quantity_on_hand;
}

async function ledgerSum(batchId: string): Promise<number> {
  const { rows } = await t.appPool.query("SELECT coalesce(sum(quantity_delta), 0)::int AS s FROM stock_movement WHERE batch_id = $1", [batchId]);
  return rows[0].s;
}

async function overviewFor(role: "pharmacist" | "doctor", query: string): Promise<StockOverview> {
  const outcome = await stockOverview(userContext(role), { query }, t.db);
  if (!outcome.ok) throw new Error(outcome.reasonCode);
  return outcome.value;
}

/** The SQLSTATE a statement run as the app role fails with. */
async function sqlState(sql: string, params: unknown[] = []): Promise<string | null> {
  return t.appPool.query(sql, params).then(
    () => null,
    (error: { code?: string }) => error.code ?? "unknown",
  );
}

describe("catalogue", () => {
  it("adds a drug with its groups, once, and refuses a duplicate", async () => {
    const ctx = pharmacist();
    const altId = uuidv7();
    const allergenId = uuidv7();
    expect(await createAlternativeGroup(ctx, { id: altId, name: "Synthetic analgesics" }, t.db)).toMatchObject({ ok: true });
    expect(await createAllergenGroup(pharmacist(), { id: allergenId, name: "Synthetic penicillins" }, t.db)).toMatchObject({ ok: true });
    expect(await createAllergenGroup(pharmacist(), { id: uuidv7(), name: "  synthetic PENICILLINS " }, t.db)).toMatchObject({
      ok: false,
      reasonCode: "name_taken",
    });

    const id = uuidv7();
    const input = {
      id,
      genericName: "Amoxicillin",
      strength: "500 mg",
      form: "capsule",
      dispensingUnit: "capsule",
      alternativeGroupId: altId,
      lowStockThreshold: 30,
      allergenGroupIds: [allergenId],
    };
    const drugCtx = pharmacist();
    expect(await createDrug(drugCtx, input, t.db)).toMatchObject({ ok: true, value: { alreadyCreated: false } });
    expect(await createDrug(pharmacist(), input, t.db)).toMatchObject({ ok: true, value: { alreadyCreated: true } });
    expect(await createDrug(pharmacist(), { ...input, id: uuidv7(), genericName: "amoxicillin " }, t.db)).toMatchObject({
      ok: false,
      reasonCode: "drug_exists",
    });
    expect(await auditFor(t, drugCtx.requestId)).toMatchObject([
      { action: "pharmacy.drug.create", outcome: "success", resource_id: id, patient_id: null },
    ]);
    const { rows } = await t.appPool.query("SELECT allergen_group_id FROM drug_allergen WHERE drug_id = $1", [id]);
    expect(rows).toEqual([{ allergen_group_id: allergenId }]);
  });

  it("updates a drug and reports what changed", async () => {
    const drugId = await makeDrug(t, { genericName: "Metformin", strength: "850 mg" });
    const allergenId = uuidv7();
    await createAllergenGroup(pharmacist(), { id: allergenId, name: "Synthetic biguanides" }, t.db);
    const base = { drugId, genericName: "Metformin", strength: "850 mg", form: "tablet", dispensingUnit: "tablet" };
    const ctx = pharmacist();
    expect(
      await updateDrug(ctx, { ...base, lowStockThreshold: 50, isActive: false, allergenGroupIds: [allergenId] }, t.db),
    ).toMatchObject({ ok: true, value: { changed: ["lowStockThreshold", "isActive", "allergenGroupIds"] } });
    expect(await auditFor(t, ctx.requestId)).toMatchObject([
      { action: "pharmacy.drug.update", outcome: "success", metadata: { changed: "lowStockThreshold,isActive,allergenGroupIds" } },
    ]);
    expect(await updateDrug(pharmacist(), { ...base, lowStockThreshold: 50, isActive: false, allergenGroupIds: [allergenId] }, t.db)).toMatchObject({
      ok: true,
      value: { changed: [] },
    });
    expect(await updateDrug(pharmacist(), { ...base, lowStockThreshold: 50, isActive: false, allergenGroupIds: [] }, t.db)).toMatchObject({
      ok: true,
      value: { changed: ["allergenGroupIds"] },
    });
  });

  it("rejects invalid input and audits the field names only", async () => {
    const ctx = pharmacist();
    const error = await createDrug(ctx, { id: uuidv7(), genericName: " ", strength: "1 g", form: "tablet", dispensingUnit: "tablet", lowStockThreshold: -1 }, t.db).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ValidationError);
    expect(await auditFor(t, ctx.requestId)).toMatchObject([
      { outcome: "failure", reason_code: "invalid_input", metadata: { fields: "genericName,lowStockThreshold" } },
    ]);
  });
});

describe("receiving", () => {
  it("creates the batch on first delivery and adds to it after", async () => {
    const drugId = await makeDrug(t);
    const first = await receive(t, drugId, 100, { batchNumber: "LOT-1", expiryDate: inDays(200) });
    const second = await receive(t, drugId, 50, { batchNumber: "LOT-1", expiryDate: inDays(200) });
    expect(second.batchId).toBe(first.batchId);
    expect(await onHand(first.batchId)).toBe(150);
    // Same number, different expiry: a different batch.
    const third = await receive(t, drugId, 5, { batchNumber: "LOT-1", expiryDate: inDays(300) });
    expect(third.batchId).not.toBe(first.batchId);
  });

  it("is safe to call twice", async () => {
    const drugId = await makeDrug(t);
    const input = { id: uuidv7(), drugId, batchNumber: "LOT-R", expiryDate: inDays(100), quantity: 40 };
    const one = await receiveStock(pharmacist(), input, t.db);
    const two = await receiveStock(pharmacist(), input, t.db);
    expect(two).toMatchObject({ ok: true, value: { alreadyRecorded: true, quantityOnHand: 40 } });
    expect(one.ok && two.ok && one.value.batchId === two.value.batchId).toBe(true);
    expect(await receiveStock(pharmacist(), { ...input, quantity: 41 }, t.db)).toMatchObject({ ok: false, reasonCode: "id_conflict" });
  });

  it("refuses expired batches and inactive drugs", async () => {
    const drugId = await makeDrug(t, { genericName: "Inactivol" });
    const input = { drugId, batchNumber: "LOT-X", quantity: 10 };
    expect(await receiveStock(pharmacist(), { id: uuidv7(), ...input, expiryDate: inDays(-1) }, t.db)).toMatchObject({
      ok: false,
      reasonCode: "expired_on_receipt",
    });
    await updateDrug(
      pharmacist(),
      { drugId, genericName: "Inactivol", strength: "500 mg", form: "tablet", dispensingUnit: "tablet", lowStockThreshold: 10, isActive: false },
      t.db,
    );
    const ctx = pharmacist();
    expect(await receiveStock(ctx, { id: uuidv7(), ...input, expiryDate: inDays(30) }, t.db)).toMatchObject({
      ok: false,
      reasonCode: "drug_inactive",
    });
    expect(await auditFor(t, ctx.requestId)).toMatchObject([{ outcome: "failure", reason_code: "drug_inactive" }]);
  });
});

describe("adjustments and their review", () => {
  it("records an adjustment flagged for review and never goes below zero", async () => {
    const drugId = await makeDrug(t);
    const { batchId, movementId: receiptId } = await receive(t, drugId, 10);
    const ctx = pharmacist();
    const id = uuidv7();
    expect(
      await adjustStock(ctx, { id, batchId, quantityDelta: -4, reason: "Synthetic: dropped", correctsMovementId: receiptId }, t.db),
    ).toMatchObject({ ok: true, value: { quantityOnHand: 6 } });
    const { rows } = await t.appPool.query("SELECT type, requires_review, corrects_movement_id FROM stock_movement WHERE id = $1", [id]);
    expect(rows[0]).toEqual({ type: "adjust", requires_review: true, corrects_movement_id: receiptId });
    expect(await auditFor(t, ctx.requestId)).toMatchObject([
      { action: "pharmacy.stock.adjust", outcome: "success", metadata: { type: "adjust", quantity: -4, corrects_movement_id: receiptId } },
    ]);

    const short = pharmacist();
    expect(await adjustStock(short, { id: uuidv7(), batchId, quantityDelta: -7, reason: "Synthetic: missing" }, t.db)).toMatchObject({
      ok: false,
      reasonCode: "insufficient_stock",
    });
    expect(await auditFor(t, short.requestId)).toMatchObject([{ outcome: "failure", metadata: { on_hand: 6 } }]);
    expect(await onHand(batchId)).toBe(6);
  });

  it("only corrects a movement on the same batch", async () => {
    const drugId = await makeDrug(t);
    const a = await receive(t, drugId, 10);
    const b = await receive(t, drugId, 10);
    expect(
      await adjustStock(pharmacist(), { id: uuidv7(), batchId: b.batchId, quantityDelta: -1, reason: "Synthetic", correctsMovementId: a.movementId }, t.db),
    ).toMatchObject({ ok: false, reasonCode: "movement_not_found" });
  });

  it("an admin reviews each flagged movement once, never their own", async () => {
    const { movementId } = await flaggedAdjustment(t);
    const awaiting = await listCorrections(userContext("admin"), { status: "awaiting" }, t.db);
    expect(awaiting.ok && awaiting.value.items.some((item) => item.movementId === movementId)).toBe(true);

    expect(
      await reviewCorrection(userContext("admin"), { id: uuidv7(), movementId, outcome: "queried", comment: null }, t.db).catch((e: unknown) => e),
    ).toBeInstanceOf(ValidationError);

    const admin = userContext("admin");
    const reviewId = uuidv7();
    const input = { id: reviewId, movementId, outcome: "queried" as const, comment: "Synthetic: check the breakage log" };
    expect(await reviewCorrection(admin, input, t.db)).toMatchObject({ ok: true, value: { alreadyReviewed: false } });
    expect(await reviewCorrection(userContext("admin"), input, t.db)).toMatchObject({ ok: true, value: { alreadyReviewed: true } });
    expect(await reviewCorrection(userContext("admin"), { ...input, id: uuidv7() }, t.db)).toMatchObject({
      ok: false,
      reasonCode: "already_reviewed",
    });
    const reviewed = await listCorrections(userContext("admin"), { status: "reviewed" }, t.db);
    expect(reviewed.ok && reviewed.value.items.find((item) => item.movementId === movementId)?.review).toMatchObject({ outcome: "queried" });

    // Someone holding both roles can't sign off their own correction.
    const both = userContext("pharmacist");
    const own = await flaggedAdjustment(t, both);
    const asAdmin = userContext("admin", { actor: { ...both.actor, role: "admin" } as typeof both.actor });
    expect(await reviewCorrection(asAdmin, { id: uuidv7(), movementId: own.movementId, outcome: "accepted" }, t.db)).toMatchObject({
      ok: false,
      reasonCode: "self_review",
    });
  });

  it("receipts and write-offs are not review items", async () => {
    const { movementId } = await receive(t, await makeDrug(t), 5);
    expect(await reviewCorrection(userContext("admin"), { id: uuidv7(), movementId, outcome: "accepted" }, t.db)).toMatchObject({
      ok: false,
      reasonCode: "not_found",
    });
  });
});

describe("expiry", () => {
  it("expired stock is never available and is written off whole", async () => {
    const drugId = await makeDrug(t, { genericName: "Expirol", lowStockThreshold: 5 });
    const expired = await expiredBatch(t, drugId, 30);
    const fresh = await receive(t, drugId, 8, { expiryDate: inDays(30) });

    const before = await overviewFor("pharmacist", "Expirol");
    if (!before.detail) throw new Error("expected detail");
    expect(before.drugs[0]).toMatchObject({ available: 8, availability: "in", expiredOnHand: 30 });
    expect(before.drugs[0]!.batches.map((b) => [b.expired, b.expiringSoon])).toEqual([
      [true, false],
      [false, true],
    ]);

    expect(await writeOffExpired(pharmacist(), { id: uuidv7(), batchId: fresh.batchId }, t.db)).toMatchObject({
      ok: false,
      reasonCode: "not_expired",
    });
    const id = uuidv7();
    expect(await writeOffExpired(pharmacist(), { id, batchId: expired }, t.db)).toMatchObject({ ok: true, value: { quantity: 30 } });
    expect(await writeOffExpired(pharmacist(), { id, batchId: expired }, t.db)).toMatchObject({ ok: true, value: { alreadyRecorded: true } });
    expect(await writeOffExpired(pharmacist(), { id: uuidv7(), batchId: expired }, t.db)).toMatchObject({
      ok: false,
      reasonCode: "nothing_to_write_off",
    });
    expect(await onHand(expired)).toBe(0);
  });
});

describe("who sees what", () => {
  it("doctors see availability only; pharmacists see quantities and alerts", async () => {
    const low = await makeDrug(t, { genericName: "Visibilol", strength: "5 mg", lowStockThreshold: 10 });
    await receive(t, low, 4);
    await makeDrug(t, { genericName: "Visibilol", strength: "10 mg" });

    const doctorView = await overviewFor("doctor", "Visibilol");
    expect(doctorView.detail).toBe(false);
    expect(doctorView.drugs.map((d) => [d.strength, d.availability])).toEqual([
      ["10 mg", "out"],
      ["5 mg", "low"],
    ]);
    expect(Object.keys(doctorView.drugs[0]!).sort()).toEqual(
      ["availability", "brandName", "dispensingUnit", "drugId", "form", "genericName", "strength"].sort(),
    );

    const pharmacistView = await overviewFor("pharmacist", "Visibilol");
    if (!pharmacistView.detail) throw new Error("expected detail");
    expect(pharmacistView.drugs.find((d) => d.drugId === low)).toMatchObject({ available: 4, availability: "low" });
    expect(pharmacistView.alerts).toMatchObject({ out: 1, low: 1 });

    expect(await drugLedger(userContext("doctor"), { drugId: low }, t.db)).toMatchObject({ ok: false, reasonCode: "availability_only" });
    const ledger = await drugLedger(userContext("admin"), { drugId: low }, t.db);
    expect(ledger.ok && ledger.value.entries.map((e) => [e.type, e.quantityDelta, e.review])).toEqual([["receive", 4, null]]);
  });
});

describe("stock take", () => {
  it("turns count differences into flagged adjustments, ignoring stock that moved after counting", async () => {
    const drugId = await makeDrug(t);
    const a = await receive(t, drugId, 100);
    const b = await receive(t, drugId, 50);
    const c = await receive(t, drugId, 20);

    const start = await startStockTake(pharmacist(), { id: uuidv7() }, t.db);
    if (!start.ok) throw new Error("no stock take");
    const takeId = start.value.stockTakeId;
    expect(await startStockTake(pharmacist(), { id: uuidv7() }, t.db)).toMatchObject({ ok: true, value: { stockTakeId: takeId, alreadyOpen: true } });

    expect(await countBatch(pharmacist(), { stockTakeId: takeId, batchId: a.batchId, countedQuantity: 97 }, t.db)).toMatchObject({
      ok: true,
      value: { expectedQuantity: 100, difference: -3 },
    });
    await countBatch(pharmacist(), { stockTakeId: takeId, batchId: b.batchId, countedQuantity: 40 }, t.db);
    // Recounted: the later count replaces the first.
    await countBatch(pharmacist(), { stockTakeId: takeId, batchId: b.batchId, countedQuantity: 50 }, t.db);
    await countBatch(pharmacist(), { stockTakeId: takeId, batchId: c.batchId, countedQuantity: 22 }, t.db);
    // Stock moves after counting: not a stock-take difference.
    await adjustStock(pharmacist(), { id: uuidv7(), batchId: a.batchId, quantityDelta: -10, reason: "Synthetic: moved after count" }, t.db);

    const open = await getOpenStockTake(pharmacist(), {}, t.db);
    expect(open.ok && open.value?.counts).toHaveLength(3);

    const ctx = pharmacist();
    expect(await completeStockTake(ctx, { stockTakeId: takeId }, t.db)).toMatchObject({ ok: true, value: { adjustments: 2 } });
    expect(await onHand(a.batchId)).toBe(87);
    expect(await onHand(b.batchId)).toBe(50);
    expect(await onHand(c.batchId)).toBe(22);
    const { rows } = await t.appPool.query(
      "SELECT batch_id, quantity_delta, requires_review FROM stock_movement WHERE stock_take_id = $1 ORDER BY quantity_delta",
      [takeId],
    );
    expect(rows).toEqual([
      { batch_id: a.batchId, quantity_delta: -3, requires_review: true },
      { batch_id: c.batchId, quantity_delta: 2, requires_review: true },
    ]);
    expect(await completeStockTake(pharmacist(), { stockTakeId: takeId }, t.db)).toMatchObject({
      ok: true,
      value: { adjustments: 2, alreadyCompleted: true },
    });
    expect(await countBatch(pharmacist(), { stockTakeId: takeId, batchId: a.batchId, countedQuantity: 1 }, t.db)).toMatchObject({
      ok: false,
      reasonCode: "stock_take_closed",
    });
    expect(await sqlState("UPDATE stock_take_count SET counted_quantity = 1 WHERE stock_take_id = $1", [takeId])).toBe("HM003");
    expect(await getOpenStockTake(pharmacist(), {}, t.db)).toEqual({ ok: true, value: null });
  });

  it("asks for a recount when a difference no longer fits, applying nothing", async () => {
    const drugId = await makeDrug(t);
    const a = await receive(t, drugId, 10);
    const b = await receive(t, drugId, 10);
    const start = await startStockTake(pharmacist(), { id: uuidv7() }, t.db);
    if (!start.ok) throw new Error("no stock take");
    const takeId = start.value.stockTakeId;
    await countBatch(pharmacist(), { stockTakeId: takeId, batchId: a.batchId, countedQuantity: 12 }, t.db);
    await countBatch(pharmacist(), { stockTakeId: takeId, batchId: b.batchId, countedQuantity: 4 }, t.db);
    await adjustStock(pharmacist(), { id: uuidv7(), batchId: b.batchId, quantityDelta: -8, reason: "Synthetic: moved after count" }, t.db);

    expect(await completeStockTake(pharmacist(), { stockTakeId: takeId }, t.db)).toMatchObject({
      ok: false,
      reasonCode: "recount_needed",
      metadata: { batch_ids: b.batchId },
    });
    expect(await onHand(a.batchId)).toBe(10);
    await countBatch(pharmacist(), { stockTakeId: takeId, batchId: b.batchId, countedQuantity: 2 }, t.db);
    expect(await completeStockTake(pharmacist(), { stockTakeId: takeId }, t.db)).toMatchObject({ ok: true, value: { adjustments: 1 } });
    expect(await onHand(a.batchId)).toBe(12);
  });

  it("rolls everything back when a movement fails part-way", async () => {
    const drugId = await makeDrug(t);
    const a = await receive(t, drugId, 10);
    const b = await receive(t, drugId, 10);
    const start = await startStockTake(pharmacist(), { id: uuidv7() }, t.db);
    if (!start.ok) throw new Error("no stock take");
    const takeId = start.value.stockTakeId;
    const [first, second] = [a.batchId, b.batchId].sort();
    await countBatch(pharmacist(), { stockTakeId: takeId, batchId: first!, countedQuantity: 9 }, t.db);
    await countBatch(pharmacist(), { stockTakeId: takeId, batchId: second!, countedQuantity: 8 }, t.db);

    // The second batch's movement fails inside the transaction, after the first was inserted.
    await t.ownerPool.query(`
      CREATE FUNCTION test_fail_second() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.batch_id = '${second}'::uuid THEN RAISE EXCEPTION 'synthetic failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_fail_second BEFORE INSERT ON stock_movement FOR EACH ROW EXECUTE FUNCTION test_fail_second();`);
    const ctx = pharmacist();
    try {
      await expect(completeStockTake(ctx, { stockTakeId: takeId }, t.db)).rejects.toThrow();
    } finally {
      await t.ownerPool.query("DROP TRIGGER test_fail_second ON stock_movement; DROP FUNCTION test_fail_second();");
    }
    expect(await onHand(first!)).toBe(10);
    expect(await ledgerSum(first!)).toBe(10);
    expect(await auditFor(t, ctx.requestId)).toMatchObject([{ outcome: "error", reason_code: "unexpected_error" }]);
    expect(await getOpenStockTake(pharmacist(), {}, t.db)).toMatchObject({ ok: true, value: { stockTakeId: takeId } });
    expect(await completeStockTake(pharmacist(), { stockTakeId: takeId }, t.db)).toMatchObject({ ok: true, value: { adjustments: 2 } });
  });
});

describe("database guards", () => {
  it("quantity moves only through the ledger, and the ledger is append-only", async () => {
    const drugId = await makeDrug(t);
    const { batchId, movementId } = await receive(t, drugId, 10);
    expect(await sqlState("UPDATE stock_batch SET quantity_on_hand = 999 WHERE id = $1", [batchId])).toBe("HM007");
    expect(await sqlState("UPDATE stock_batch SET expiry_date = expiry_date + 365 WHERE id = $1", [batchId])).toBe("HM003");
    expect(await sqlState("DELETE FROM stock_batch WHERE id = $1", [batchId])).toBe("42501");
    expect(await sqlState("UPDATE stock_movement SET quantity_delta = 999 WHERE id = $1", [movementId])).toBe("42501");
    expect(await sqlState("DELETE FROM stock_movement WHERE id = $1", [movementId])).toBe("42501");
    expect(
      await sqlState(
        "INSERT INTO stock_batch (id, drug_id, batch_number, expiry_date, quantity_on_hand) VALUES ($1, $2, 'X', '2099-01-01', 5)",
        [uuidv7(), drugId],
      ),
    ).toBe("HM007");
    expect(await onHand(batchId)).toBe(10);
  });

  it("refuses a movement that would go negative, names the wrong drug, or dispenses expired stock", async () => {
    const drugId = await makeDrug(t);
    const other = await makeDrug(t);
    const { batchId } = await receive(t, drugId, 3);
    const insert = (batch: string, drug: string, type: string, delta: number) =>
      sqlState(
        `INSERT INTO stock_movement (id, batch_id, drug_id, type, quantity_delta, requires_review, actor_id)
         VALUES ($1, $2, $3, $4::"StockMovementType", $5, false, $6)`,
        [uuidv7(), batch, drug, type, delta, uuidv7()],
      );
    expect(await insert(batchId, drugId, "dispense", -4)).toBe("23514");
    expect(await insert(batchId, other, "dispense", -1)).toBe("HM007");
    expect(await insert(batchId, drugId, "receive", -1)).toBe("23514");
    expect(await insert(batchId, drugId, "adjust", -1)).toBe("23514"); // adjust must be flagged and give a reason
    expect(await onHand(batchId)).toBe(3);

    const expired = await expiredBatch(t, drugId, 5);
    expect(await insert(expired, drugId, "dispense", -1)).toBe("HM008");
  });
});

describe("concurrency and the ledger invariant (rule 10)", () => {
  it("simultaneous takes from one batch never overdraw it", async () => {
    const drugId = await makeDrug(t);
    const { batchId } = await receive(t, drugId, 20);
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        adjustStock(pharmacist(), { id: uuidv7(), batchId, quantityDelta: -3, reason: "Synthetic: concurrent" }, t.db),
      ),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(6);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.reasonCode === "insufficient_stock")).toBe(true);
    expect(await onHand(batchId)).toBe(2);
    expect(await ledgerSum(batchId)).toBe(2);
  });

  it("the database alone stops concurrent raw movements overdrawing a batch", async () => {
    const drugId = await makeDrug(t);
    const { batchId } = await receive(t, drugId, 5);
    const states = await Promise.all(
      Array.from({ length: 8 }, () =>
        sqlState(
          `INSERT INTO stock_movement (id, batch_id, drug_id, type, quantity_delta, requires_review, actor_id)
           VALUES ($1, $2, $3, 'dispense', -1, false, $4)`,
          [uuidv7(), batchId, drugId, uuidv7()],
        ),
      ),
    );
    expect(states.filter((s) => s === null)).toHaveLength(5);
    expect(states.filter((s) => s !== null).every((s) => s === "23514")).toBe(true);
    expect(await onHand(batchId)).toBe(0);
  });

  it("every batch's quantity equals the sum of its ledger after a mixed workload", async () => {
    const drugId = await makeDrug(t);
    const batches = [await receive(t, drugId, 40), await receive(t, drugId, 25)];
    const operations = Array.from({ length: 30 }, (_, i) => {
      const batchId = batches[i % 2]!.batchId;
      if (i % 5 === 0) return receive(t, drugId, 7, { batchNumber: `MIX-${i % 2}`, expiryDate: inDays(90) });
      return adjustStock(pharmacist(), { id: uuidv7(), batchId, quantityDelta: i % 3 === 0 ? 2 : -4, reason: "Synthetic: mixed" }, t.db);
    });
    await Promise.allSettled(operations);
    expect(await ledgerDrift(t)).toEqual([]);
    for (const { batchId } of batches) {
      expect(await onHand(batchId)).toBe(await ledgerSum(batchId));
      expect(await onHand(batchId)).toBeGreaterThanOrEqual(0);
    }
  });
});
