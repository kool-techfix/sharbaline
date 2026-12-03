import "server-only";
import { z } from "zod";
import { uuidv7 } from "@/lib/ids";
import { isExpired } from "@/lib/domain/stock";
import { defineService } from "@/server/kernel/define-service";
import { fail, ok, type Outcome } from "@/server/kernel/outcome";
import { actorId } from "../patients/shared";
import { existingMovement, hospitalToday, lockBatch, reasonText, units } from "./shared";

/*
 * Stock movements other than dispensing (M5a; D-006, D-042): receiving a delivery, manual
 * adjustments (flagged for admin review) and writing off expired batches. Each is one ledger row;
 * the movement id comes from the client, so a retry returns the first result.
 */

const optionalNote = z
  .string()
  .trim()
  .max(500)
  .nullish()
  .transform((v) => (v && v.length >= 3 ? v : null));

interface MovementResult {
  movementId: string;
  batchId: string;
  quantityOnHand: number;
  alreadyRecorded: boolean;
}

async function onHand(tx: Parameters<typeof lockBatch>[0], batchId: string): Promise<number> {
  const batch = await tx.stockBatch.findUniqueOrThrow({ where: { id: batchId }, select: { quantityOnHand: true } });
  return batch.quantityOnHand;
}

/**
 * Receive a delivery into a batch: the batch is found by drug, number and expiry, or created.
 * Batches already past their expiry are refused: they could never be dispensed.
 */
export const receiveStock = defineService({
  action: "pharmacy.stock.receive",
  input: z.object({
    id: z.uuid(),
    drugId: z.uuid(),
    batchNumber: z.string().trim().min(1).max(60),
    expiryDate: z.iso.date(),
    supplier: z
      .string()
      .trim()
      .max(120)
      .nullish()
      .transform((v) => v || null),
    quantity: units,
    note: optionalNote,
  }),
  permission: { resource: "stock", action: "create" },
  async run({ tx, input, ctx }): Promise<Outcome<MovementResult>> {
    const retry = await existingMovement(tx, input.id);
    if (retry) {
      if (retry.type !== "receive" || retry.quantityDelta !== input.quantity) return fail("id_conflict", "pharmacy.error.idConflict");
      return ok({ movementId: input.id, batchId: retry.batchId, quantityOnHand: await onHand(tx, retry.batchId), alreadyRecorded: true });
    }
    const drug = await tx.drug.findUnique({ where: { id: input.drugId }, select: { isActive: true } });
    if (!drug) return fail("not_found", "pharmacy.error.drugNotFound");
    if (!drug.isActive) return fail("drug_inactive", "pharmacy.error.drugInactive");
    if (isExpired(input.expiryDate, await hospitalToday(tx))) return fail("expired_on_receipt", "pharmacy.error.expiredOnReceipt");

    // Two deliveries of the same new batch at once: one creates it, both add to it.
    await tx.$executeRaw`
      INSERT INTO stock_batch (id, drug_id, batch_number, expiry_date, supplier)
      VALUES (${uuidv7()}::uuid, ${input.drugId}::uuid, ${input.batchNumber}, ${input.expiryDate}::date, ${input.supplier})
      ON CONFLICT (drug_id, batch_number, expiry_date) DO NOTHING`;
    const found = await tx.stockBatch.findUniqueOrThrow({
      where: { drugId_batchNumber_expiryDate: { drugId: input.drugId, batchNumber: input.batchNumber, expiryDate: new Date(`${input.expiryDate}T00:00:00Z`) } },
      select: { id: true },
    });
    const batch = (await lockBatch(tx, found.id))!;
    await tx.stockMovement.create({
      data: {
        id: input.id,
        batchId: batch.id,
        drugId: input.drugId,
        type: "receive",
        quantityDelta: input.quantity,
        reason: input.note,
        requiresReview: false,
        actorId: actorId(ctx),
      },
    });
    return ok({ movementId: input.id, batchId: batch.id, quantityOnHand: batch.quantity_on_hand + input.quantity, alreadyRecorded: false });
  },
  audit: {
    resourceType: "stock_movement",
    resourceId: (input) => input.id,
    metadata: (input, value) => ({ type: "receive", drug_id: input.drugId, batch_id: value?.batchId ?? null, quantity: input.quantity }),
  },
});

/**
 * A manual adjustment: breakage, a miscount, or correcting an earlier movement (a dispensing
 * error, a delivery entered wrong). Never changes the original; always flagged for admin review.
 */
export const adjustStock = defineService({
  action: "pharmacy.stock.adjust",
  input: z.object({
    id: z.uuid(),
    batchId: z.uuid(),
    quantityDelta: z
      .number()
      .int()
      .min(-10_000_000)
      .max(10_000_000)
      .refine((v) => v !== 0, { message: "An adjustment changes the quantity" }),
    reason: reasonText,
    correctsMovementId: z
      .uuid()
      .nullish()
      .transform((v) => v ?? null),
  }),
  permission: { resource: "stock_corrections", action: "create" },
  async run({ tx, input, ctx }): Promise<Outcome<MovementResult>> {
    const retry = await existingMovement(tx, input.id);
    if (retry) {
      if (retry.type !== "adjust" || retry.batchId !== input.batchId || retry.quantityDelta !== input.quantityDelta) {
        return fail("id_conflict", "pharmacy.error.idConflict");
      }
      return ok({ movementId: input.id, batchId: input.batchId, quantityOnHand: await onHand(tx, input.batchId), alreadyRecorded: true });
    }
    const batch = await lockBatch(tx, input.batchId);
    if (!batch) return fail("not_found", "pharmacy.error.batchNotFound");
    if (input.correctsMovementId) {
      const original = await tx.stockMovement.findUnique({ where: { id: input.correctsMovementId }, select: { batchId: true } });
      if (!original || original.batchId !== input.batchId) return fail("movement_not_found", "pharmacy.error.movementNotFound");
    }
    const after = batch.quantity_on_hand + input.quantityDelta;
    if (after < 0) {
      return fail("insufficient_stock", "pharmacy.error.insufficientStock", { metadata: { on_hand: batch.quantity_on_hand } });
    }
    await tx.stockMovement.create({
      data: {
        id: input.id,
        batchId: batch.id,
        drugId: batch.drug_id,
        type: "adjust",
        quantityDelta: input.quantityDelta,
        reason: input.reason,
        correctsMovementId: input.correctsMovementId,
        requiresReview: true,
        actorId: actorId(ctx),
      },
    });
    return ok({ movementId: input.id, batchId: batch.id, quantityOnHand: after, alreadyRecorded: false });
  },
  audit: {
    resourceType: "stock_movement",
    resourceId: (input) => input.id,
    metadata: (input) => ({
      type: "adjust",
      batch_id: input.batchId,
      quantity: input.quantityDelta,
      corrects_movement_id: input.correctsMovementId,
    }),
  },
});

/**
 * Take an expired batch out of stock (D-006, D-042): everything left in it, in one movement.
 * Expired stock already counts as unavailable; this records that it physically left the shelf.
 */
export const writeOffExpired = defineService({
  action: "pharmacy.stock.write_off_expired",
  input: z.object({ id: z.uuid(), batchId: z.uuid() }),
  permission: { resource: "stock", action: "update" },
  async run({ tx, input, ctx }): Promise<Outcome<MovementResult & { quantity: number }>> {
    const retry = await existingMovement(tx, input.id);
    if (retry) {
      if (retry.type !== "expire" || retry.batchId !== input.batchId) return fail("id_conflict", "pharmacy.error.idConflict");
      return ok({ movementId: input.id, batchId: input.batchId, quantityOnHand: 0, quantity: -retry.quantityDelta, alreadyRecorded: true });
    }
    const batch = await lockBatch(tx, input.batchId);
    if (!batch) return fail("not_found", "pharmacy.error.batchNotFound");
    if (!isExpired(batch.expiry_date, batch.today)) return fail("not_expired", "pharmacy.error.notExpired");
    if (batch.quantity_on_hand === 0) return fail("nothing_to_write_off", "pharmacy.error.nothingToWriteOff");
    await tx.stockMovement.create({
      data: {
        id: input.id,
        batchId: batch.id,
        drugId: batch.drug_id,
        type: "expire",
        quantityDelta: -batch.quantity_on_hand,
        requiresReview: false,
        actorId: actorId(ctx),
      },
    });
    return ok({ movementId: input.id, batchId: batch.id, quantityOnHand: 0, quantity: batch.quantity_on_hand, alreadyRecorded: false });
  },
  audit: {
    resourceType: "stock_movement",
    resourceId: (input) => input.id,
    metadata: (input, value) => ({ type: "expire", batch_id: input.batchId, quantity: value?.quantity ?? null }),
  },
});
