import { uuidv7 } from "@/lib/ids";
import { addDays } from "@/lib/domain/stock";
import { hospitalDateKey } from "@/lib/time";
import type { RequestContext } from "@/server/kernel/context";
import { createDrug } from "@/server/services/pharmacy/catalogue";
import { adjustStock, receiveStock } from "@/server/services/pharmacy/stock";
import { userContext } from "./context";
import type { TestDatabase } from "./db";

/** Synthetic catalogue and stock for pharmacy tests. Drug names are real generics, made-up batches. */

export const today = () => hospitalDateKey(new Date());
export const inDays = (days: number) => addDays(today(), days);

let drugCounter = 0;

export async function makeDrug(
  t: TestDatabase,
  overrides: Partial<{ genericName: string; strength: string; lowStockThreshold: number; alternativeGroupId: string | null }> = {},
): Promise<string> {
  const id = uuidv7();
  drugCounter += 1;
  const outcome = await createDrug(
    userContext("pharmacist"),
    {
      id,
      genericName: overrides.genericName ?? `Testamol ${drugCounter}-${id.slice(-6)}`,
      strength: overrides.strength ?? "500 mg",
      form: "tablet",
      dispensingUnit: "tablet",
      lowStockThreshold: overrides.lowStockThreshold ?? 10,
      alternativeGroupId: overrides.alternativeGroupId ?? null,
    },
    t.db,
  );
  if (!outcome.ok) throw new Error(`makeDrug: ${outcome.reasonCode}`);
  return id;
}

export async function receive(
  t: TestDatabase,
  drugId: string,
  quantity: number,
  options: { expiryDate?: string; batchNumber?: string; ctx?: RequestContext } = {},
): Promise<{ batchId: string; movementId: string }> {
  const id = uuidv7();
  const outcome = await receiveStock(
    options.ctx ?? userContext("pharmacist"),
    { id, drugId, batchNumber: options.batchNumber ?? `B-${id.slice(-8)}`, expiryDate: options.expiryDate ?? inDays(365), quantity },
    t.db,
  );
  if (!outcome.ok) throw new Error(`receive: ${outcome.reasonCode}`);
  return { batchId: outcome.value.batchId, movementId: id };
}

/** A batch already past its expiry. Receiving refuses those, so the owner role backdates one. */
export async function expiredBatch(t: TestDatabase, drugId: string, quantity: number): Promise<string> {
  const { batchId } = await receive(t, drugId, quantity, { expiryDate: today() });
  // The guard forbids changing expiry for the app; the migration owner stands in for time passing.
  await t.ownerPool.query("ALTER TABLE stock_batch DISABLE TRIGGER stock_batch_guard");
  try {
    await t.ownerPool.query("UPDATE stock_batch SET expiry_date = $2::date WHERE id = $1", [batchId, inDays(-1)]);
  } finally {
    await t.ownerPool.query("ALTER TABLE stock_batch ENABLE TRIGGER stock_batch_guard");
  }
  return batchId;
}

/** A flagged adjustment made by a fresh pharmacist. */
export async function flaggedAdjustment(t: TestDatabase, ctx: RequestContext = userContext("pharmacist")) {
  const drugId = await makeDrug(t);
  const { batchId } = await receive(t, drugId, 20);
  const id = uuidv7();
  const outcome = await adjustStock(ctx, { id, batchId, quantityDelta: -2, reason: "Synthetic: broken bottle" }, t.db);
  if (!outcome.ok) throw new Error(`adjust: ${outcome.reasonCode}`);
  return { movementId: id, batchId, drugId };
}

/** quantity_on_hand vs the ledger sum for every batch; empty when the invariant holds. */
export async function ledgerDrift(t: TestDatabase) {
  const { rows } = await t.appPool.query("SELECT batch_id, quantity_on_hand, ledger_sum FROM stock_ledger_drift");
  return rows;
}
