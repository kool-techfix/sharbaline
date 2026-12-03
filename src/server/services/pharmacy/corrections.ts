import "server-only";
import { z } from "zod";
import { defineService } from "@/server/kernel/define-service";
import { fail, ok, type Outcome } from "@/server/kernel/outcome";
import { actorId } from "../patients/shared";

/*
 * Stock corrections flagged for review (scope §4.1, D-009, D-042). Every adjust movement lands
 * here: dispensing-error corrections, breakage, stock-take differences. Admin reviews each once,
 * never their own, and queries it with a comment when it needs following up.
 */

export interface FlaggedMovement {
  movementId: string;
  drugId: string;
  drugName: string;
  batchId: string;
  batchNumber: string;
  quantityDelta: number;
  reason: string | null;
  fromStockTake: boolean;
  correctsMovementId: string | null;
  actorId: string;
  actorName: string | null;
  occurredAt: Date;
  review: { outcome: "accepted" | "queried"; comment: string | null; reviewerName: string | null; reviewedAt: Date } | null;
}

const LIST_LIMIT = 200;

/** Flagged movements awaiting review (oldest first), or the most recently reviewed. */
export const listCorrections = defineService({
  action: "pharmacy.corrections.list",
  input: z.object({ status: z.enum(["awaiting", "reviewed"]) }),
  permission: { resource: "stock_corrections", action: "read" },
  async run({ tx, input }): Promise<Outcome<{ items: FlaggedMovement[]; truncated: boolean }>> {
    const awaiting = input.status === "awaiting";
    const rows = await tx.stockMovement.findMany({
      where: { requiresReview: true, review: awaiting ? { is: null } : { isNot: null } },
      orderBy: awaiting ? { occurredAt: "asc" } : { review: { reviewedAt: "desc" } },
      take: LIST_LIMIT + 1,
      include: {
        drug: { select: { genericName: true, strength: true, form: true } },
        batch: { select: { batchNumber: true } },
        review: true,
      },
    });
    const userIds = [...new Set(rows.flatMap((r) => [r.actorId, ...(r.review ? [r.review.reviewerId] : [])]))];
    const users = await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, displayName: true } });
    const nameOf = new Map(users.map((u) => [u.id, u.displayName]));
    const items = rows.slice(0, LIST_LIMIT).map(
      (r): FlaggedMovement => ({
        movementId: r.id,
        drugId: r.drugId,
        drugName: `${r.drug.genericName} ${r.drug.strength} ${r.drug.form}`,
        batchId: r.batchId,
        batchNumber: r.batch.batchNumber,
        quantityDelta: r.quantityDelta,
        reason: r.reason,
        fromStockTake: r.stockTakeId !== null,
        correctsMovementId: r.correctsMovementId,
        actorId: r.actorId,
        actorName: nameOf.get(r.actorId) ?? null,
        occurredAt: r.occurredAt,
        review: r.review
          ? {
              outcome: r.review.outcome,
              comment: r.review.comment,
              reviewerName: nameOf.get(r.review.reviewerId) ?? null,
              reviewedAt: r.review.reviewedAt,
            }
          : null,
      }),
    );
    return ok({ items, truncated: rows.length > LIST_LIMIT });
  },
  audit: {
    resourceType: "stock_movement",
    metadata: (input, value) => ({ status: input.status, count: value?.items.length ?? null }),
  },
});

/** Review one flagged movement. Safe to call twice. */
export const reviewCorrection = defineService({
  action: "pharmacy.corrections.review",
  input: z
    .object({
      id: z.uuid(),
      movementId: z.uuid(),
      outcome: z.enum(["accepted", "queried"]),
      comment: z
        .string()
        .trim()
        .max(1000)
        .nullish()
        .transform((v) => v || null),
    })
    .refine((v) => v.comment === null || v.comment.length >= 3, { path: ["comment"], message: "Too short" })
    .refine((v) => v.outcome !== "queried" || v.comment !== null, { path: ["comment"], message: "Say what needs following up" }),
  permission: { resource: "stock_corrections", action: "review" },
  async run({ tx, input, ctx }): Promise<Outcome<{ reviewId: string; alreadyReviewed: boolean }>> {
    const reviewer = actorId(ctx);
    // Two admins reviewing the same movement at once: the second sees the first's review.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`stock_review:${input.movementId}`}))`;
    const existing = await tx.stockMovementReview.findUnique({ where: { movementId: input.movementId } });
    if (existing) {
      if (existing.id !== input.id) return fail("already_reviewed", "pharmacy.error.alreadyReviewed");
      return ok({ reviewId: existing.id, alreadyReviewed: true });
    }
    const movement = await tx.stockMovement.findUnique({
      where: { id: input.movementId },
      select: { requiresReview: true, actorId: true },
    });
    if (!movement || !movement.requiresReview) return fail("not_found", "pharmacy.error.movementNotFound");
    if (movement.actorId === reviewer) return fail("self_review", "pharmacy.error.selfReview");
    await tx.stockMovementReview.create({
      data: { id: input.id, movementId: input.movementId, reviewerId: reviewer, outcome: input.outcome, comment: input.comment },
    });
    return ok({ reviewId: input.id, alreadyReviewed: false });
  },
  audit: {
    resourceType: "stock_movement",
    resourceId: (input) => input.movementId,
    metadata: (input) => ({ outcome: input.outcome }),
  },
});
