import "server-only";
import { z } from "zod";
import { stockTakeDifference } from "@/lib/domain/stock";
import { uuidv7 } from "@/lib/ids";
import type { Tx } from "@/server/db/tx";
import { defineService } from "@/server/kernel/define-service";
import { fail, ok, type Outcome } from "@/server/kernel/outcome";
import { actorId } from "../patients/shared";
import { seesStockDetail } from "./shared";

/*
 * Guided stock count (scope §5.1 M5). One stock take is open at a time. The pharmacist counts
 * batches (recounting replaces the count while it's open); completing it turns every difference
 * into an adjust movement, flagged for admin review like any manual adjustment (D-042). Batches
 * found on the shelf that the system doesn't know are received, not counted.
 */

const STOCK_TAKE_REASON = "Stock take difference";

interface TakeRow {
  id: string;
  completed_at: Date | null;
}

async function lockTake(tx: Tx, id: string, mode: "share" | "update"): Promise<TakeRow | null> {
  const rows =
    mode === "update"
      ? await tx.$queryRaw<TakeRow[]>`SELECT id, completed_at FROM stock_take WHERE id = ${id}::uuid FOR UPDATE`
      : await tx.$queryRaw<TakeRow[]>`SELECT id, completed_at FROM stock_take WHERE id = ${id}::uuid FOR SHARE`;
  return rows[0] ?? null;
}

/** Start a stock take, or return the one already open. */
export const startStockTake = defineService({
  action: "pharmacy.stock_take.start",
  input: z.object({ id: z.uuid() }),
  permission: { resource: "stock", action: "create" },
  async run({ tx, input, ctx }): Promise<Outcome<{ stockTakeId: string; alreadyOpen: boolean }>> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('stock_take'))`;
    const open = await tx.stockTake.findFirst({ where: { completedAt: null }, select: { id: true } });
    if (open) return ok({ stockTakeId: open.id, alreadyOpen: open.id !== input.id });
    const existing = await tx.stockTake.findUnique({ where: { id: input.id }, select: { id: true } });
    if (existing) return fail("stock_take_closed", "pharmacy.error.stockTakeClosed");
    await tx.stockTake.create({ data: { id: input.id, startedById: actorId(ctx) } });
    return ok({ stockTakeId: input.id, alreadyOpen: false });
  },
  audit: { resourceType: "stock_take", resourceId: (input, value) => value?.stockTakeId ?? input.id },
});

/** Record (or replace) the count for one batch. */
export const countBatch = defineService({
  action: "pharmacy.stock_take.count",
  input: z.object({ stockTakeId: z.uuid(), batchId: z.uuid(), countedQuantity: z.number().int().min(0).max(10_000_000) }),
  permission: { resource: "stock", action: "update" },
  async run({ tx, input, ctx }): Promise<Outcome<{ expectedQuantity: number; difference: number }>> {
    const take = await lockTake(tx, input.stockTakeId, "share");
    if (!take) return fail("not_found", "pharmacy.error.stockTakeNotFound");
    if (take.completed_at) return fail("stock_take_closed", "pharmacy.error.stockTakeClosed");
    const batch = await tx.stockBatch.findUnique({ where: { id: input.batchId }, select: { quantityOnHand: true } });
    if (!batch) return fail("not_found", "pharmacy.error.batchNotFound");
    const row = {
      countedQuantity: input.countedQuantity,
      expectedQuantity: batch.quantityOnHand,
      countedById: actorId(ctx),
      countedAt: new Date(),
    };
    await tx.stockTakeCount.upsert({
      where: { stockTakeId_batchId: { stockTakeId: input.stockTakeId, batchId: input.batchId } },
      create: { stockTakeId: input.stockTakeId, batchId: input.batchId, ...row },
      update: row,
    });
    return ok({ expectedQuantity: batch.quantityOnHand, difference: stockTakeDifference(input.countedQuantity, batch.quantityOnHand) });
  },
  audit: {
    resourceType: "stock_take",
    resourceId: (input) => input.stockTakeId,
    metadata: (input, value) => ({ batch_id: input.batchId, counted: input.countedQuantity, difference: value?.difference ?? null }),
  },
});

/**
 * Close the stock take: one adjust movement per batch whose count differs. If stock moved since a
 * batch was counted so the difference no longer fits (it would go below zero), nothing is
 * applied and those batches are named for a recount.
 */
export const completeStockTake = defineService({
  action: "pharmacy.stock_take.complete",
  input: z.object({ stockTakeId: z.uuid() }),
  permission: { resource: "stock_corrections", action: "create" },
  async run({ tx, input, ctx }): Promise<Outcome<{ adjustments: number; alreadyCompleted: boolean }>> {
    const take = await lockTake(tx, input.stockTakeId, "update");
    if (!take) return fail("not_found", "pharmacy.error.stockTakeNotFound");
    if (take.completed_at) {
      const adjustments = await tx.stockMovement.count({ where: { stockTakeId: input.stockTakeId } });
      return ok({ adjustments, alreadyCompleted: true });
    }
    // Lock the counted batches in a fixed order so two writers never deadlock on them.
    const counted = await tx.$queryRaw<{ batch_id: string; drug_id: string; counted: number; expected: number; on_hand: number }[]>`
      SELECT c.batch_id, b.drug_id, c.counted_quantity AS counted, c.expected_quantity AS expected, b.quantity_on_hand AS on_hand
      FROM stock_take_count c JOIN stock_batch b ON b.id = c.batch_id
      WHERE c.stock_take_id = ${input.stockTakeId}::uuid
      ORDER BY c.batch_id
      FOR UPDATE OF b`;
    const changes = counted
      .map((row) => ({ ...row, delta: stockTakeDifference(row.counted, row.expected) }))
      .filter((row) => row.delta !== 0);
    const misfits = changes.filter((row) => row.on_hand + row.delta < 0).map((row) => row.batch_id);
    if (misfits.length > 0) {
      return fail("recount_needed", "pharmacy.error.recountNeeded", { metadata: { batch_ids: misfits.join(",") } });
    }
    const actor = actorId(ctx);
    for (const row of changes) {
      await tx.stockMovement.create({
        data: {
          id: uuidv7(),
          batchId: row.batch_id,
          drugId: row.drug_id,
          type: "adjust",
          quantityDelta: row.delta,
          reason: STOCK_TAKE_REASON,
          stockTakeId: input.stockTakeId,
          requiresReview: true,
          actorId: actor,
        },
      });
    }
    await tx.stockTake.update({ where: { id: input.stockTakeId }, data: { completedAt: new Date(), completedById: actor } });
    return ok({ adjustments: changes.length, alreadyCompleted: false });
  },
  audit: {
    resourceType: "stock_take",
    resourceId: (input) => input.stockTakeId,
    metadata: (_input, value) => ({ adjustments: value?.adjustments ?? null }),
  },
});

export interface StockTakeView {
  stockTakeId: string;
  startedAt: Date;
  counts: { batchId: string; countedQuantity: number; expectedQuantity: number; countedAt: Date }[];
}

/** The open stock take and its counts so far, or null. Pharmacist and admin only. */
export const getOpenStockTake = defineService({
  action: "pharmacy.stock_take.current",
  input: z.object({}).strict(),
  permission: { resource: "stock", action: "read" },
  async run({ tx, ctx }): Promise<Outcome<StockTakeView | null>> {
    if (!seesStockDetail(ctx)) return fail("availability_only", "pharmacy.error.availabilityOnly");
    const take = await tx.stockTake.findFirst({
      where: { completedAt: null },
      include: { counts: { orderBy: { countedAt: "asc" } } },
    });
    if (!take) return ok(null);
    return ok({
      stockTakeId: take.id,
      startedAt: take.startedAt,
      counts: take.counts.map((c) => ({
        batchId: c.batchId,
        countedQuantity: c.countedQuantity,
        expectedQuantity: c.expectedQuantity,
        countedAt: c.countedAt,
      })),
    });
  },
  audit: { resourceType: "stock_take", resourceId: (_input, value) => value?.stockTakeId ?? null },
});
