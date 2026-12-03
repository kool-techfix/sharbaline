import "server-only";
import { z } from "zod";
import type { Tx } from "@/server/db/tx";
import type { RequestContext } from "@/server/kernel/context";
import type { Role } from "@/server/permissions/roles";

/*
 * Shared by the pharmacy services (M5a; D-006, D-042). Stock holds no patient data, so these
 * audit entries never carry a patient id. The ledger is the stock_movement table: its insert
 * trigger moves the batch's quantity, so services only ever insert movements, after locking the
 * batch row so two pharmacists can't both take the last units.
 */

/** Roles that see quantities, batches and the ledger. Doctors and nurses see availability only. */
const STOCK_DETAIL_ROLES: readonly Role[] = ["pharmacist", "admin"];

export const seesStockDetail = (ctx: RequestContext) =>
  ctx.actor.kind === "user" && STOCK_DETAIL_ROLES.includes(ctx.actor.role);

/** Catalogue text: trimmed, never blank. */
export const name = (max: number) => z.string().trim().min(1).max(max);

/** Free text where a reason is required (adjustments, queried reviews). */
export const reasonText = z.string().trim().min(3).max(500);

/** A whole number of dispensing units (D-042). */
export const units = z.number().int().min(1).max(10_000_000);

export interface LockedBatch {
  id: string;
  drug_id: string;
  batch_number: string;
  expiry_date: string;
  quantity_on_hand: number;
  /** Hospital date when the lock was taken, "YYYY-MM-DD". */
  today: string;
}

/** The batch, locked to the end of the transaction, or null. */
export async function lockBatch(tx: Tx, batchId: string): Promise<LockedBatch | null> {
  const rows = await tx.$queryRaw<LockedBatch[]>`
    SELECT id, drug_id, batch_number, expiry_date::text AS expiry_date, quantity_on_hand, hospital_today()::text AS today
    FROM stock_batch WHERE id = ${batchId}::uuid FOR UPDATE`;
  return rows[0] ?? null;
}

export async function hospitalToday(tx: Tx): Promise<string> {
  const rows = await tx.$queryRaw<{ today: string }[]>`SELECT hospital_today()::text AS today`;
  return rows[0]!.today;
}

/** An existing movement with this id: a retry of a request that already went through. */
export async function existingMovement(tx: Tx, id: string) {
  return tx.stockMovement.findUnique({ where: { id }, select: { batchId: true, type: true, quantityDelta: true } });
}
