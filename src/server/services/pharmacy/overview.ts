import "server-only";
import { z } from "zod";
import { availabilityOf, availableQuantity, isExpired, isExpiringSoon, type Availability } from "@/lib/domain/stock";
import { defineService } from "@/server/kernel/define-service";
import { fail, ok, type Outcome } from "@/server/kernel/outcome";
import { hospitalToday, seesStockDetail } from "./shared";

/*
 * Reading stock (M5a). Pharmacist and admin see quantities, batches, groups and alerts; doctors
 * and nurses, who also hold stock "read", see each active drug's availability only (scope §4.1).
 * Availability counts unexpired batches only (D-006).
 */

const dateKey = (d: Date) => d.toISOString().slice(0, 10);

export interface DrugSummary {
  drugId: string;
  genericName: string;
  brandName: string | null;
  strength: string;
  form: string;
  dispensingUnit: string;
  availability: Availability;
}

export interface BatchDetail {
  batchId: string;
  batchNumber: string;
  expiryDate: string;
  supplier: string | null;
  quantityOnHand: number;
  expired: boolean;
  expiringSoon: boolean;
}

export interface DrugDetail extends DrugSummary {
  isActive: boolean;
  lowStockThreshold: number;
  alternativeGroup: { id: string; name: string } | null;
  allergenGroups: { id: string; name: string }[];
  /** Unexpired units. */
  available: number;
  /** Units still on the shelf in expired batches, waiting to be written off. */
  expiredOnHand: number;
  batches: BatchDetail[];
}

export interface StockAlerts {
  out: number;
  low: number;
  expiringSoon: number;
  expiredOnHand: number;
}

export type StockOverview =
  | { detail: false; today: string; drugs: DrugSummary[] }
  | {
      detail: true;
      today: string;
      drugs: DrugDetail[];
      alerts: StockAlerts;
      groups: { alternative: { id: string; name: string }[]; allergen: { id: string; name: string }[] };
    };

export const stockOverview = defineService({
  action: "pharmacy.stock.overview",
  input: z.object({
    query: z
      .string()
      .trim()
      .max(60)
      .optional()
      .transform((v) => v || null),
    includeInactive: z.boolean().default(false),
  }),
  permission: { resource: "stock", action: "read" },
  async run({ tx, input, ctx }): Promise<Outcome<StockOverview>> {
    const detail = seesStockDetail(ctx);
    const today = await hospitalToday(tx);
    const drugs = await tx.drug.findMany({
      where: {
        ...(detail && input.includeInactive ? {} : { isActive: true }),
        ...(input.query
          ? {
              OR: [
                { genericName: { contains: input.query, mode: "insensitive" } },
                { brandName: { contains: input.query, mode: "insensitive" } },
              ],
            }
          : {}),
      },
      orderBy: [{ genericName: "asc" }, { strength: "asc" }],
      include: {
        batches: { where: { quantityOnHand: { gt: 0 } }, orderBy: { expiryDate: "asc" } },
        alternativeGroup: { select: { id: true, name: true } },
        allergens: { select: { allergenGroup: { select: { id: true, name: true } } } },
      },
    });

    const rows = drugs.map((drug) => {
      const batches = drug.batches.map(
        (b): BatchDetail => ({
          batchId: b.id,
          batchNumber: b.batchNumber,
          expiryDate: dateKey(b.expiryDate),
          supplier: b.supplier,
          quantityOnHand: b.quantityOnHand,
          expired: isExpired(dateKey(b.expiryDate), today),
          expiringSoon: isExpiringSoon(dateKey(b.expiryDate), today),
        }),
      );
      const available = availableQuantity(batches, today);
      const summary: DrugSummary = {
        drugId: drug.id,
        genericName: drug.genericName,
        brandName: drug.brandName,
        strength: drug.strength,
        form: drug.form,
        dispensingUnit: drug.dispensingUnit,
        availability: availabilityOf(available, drug.lowStockThreshold),
      };
      return { drug, summary, batches, available };
    });

    if (!detail) return ok({ detail: false, today, drugs: rows.map((r) => r.summary) });

    const details = rows.map(
      ({ drug, summary, batches, available }): DrugDetail => ({
        ...summary,
        isActive: drug.isActive,
        lowStockThreshold: drug.lowStockThreshold,
        alternativeGroup: drug.alternativeGroup,
        allergenGroups: drug.allergens.map((a) => a.allergenGroup),
        available,
        expiredOnHand: batches.filter((b) => b.expired).reduce((sum, b) => sum + b.quantityOnHand, 0),
        batches,
      }),
    );
    const active = details.filter((d) => d.isActive);
    const alerts: StockAlerts = {
      out: active.filter((d) => d.availability === "out").length,
      low: active.filter((d) => d.availability === "low").length,
      expiringSoon: details.reduce((n, d) => n + d.batches.filter((b) => b.expiringSoon).length, 0),
      expiredOnHand: details.reduce((n, d) => n + d.batches.filter((b) => b.expired).length, 0),
    };
    // One connection per transaction: queries run one after another.
    const alternative = await tx.drugAlternativeGroup.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } });
    const allergen = await tx.allergenGroup.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } });
    return ok({ detail: true, today, drugs: details, alerts, groups: { alternative, allergen } });
  },
  audit: {
    resourceType: "drug",
    metadata: (_input, value) => ({ count: value?.drugs.length ?? null, detail: value?.detail ?? null }),
  },
});

export interface LedgerEntry {
  movementId: string;
  batchId: string;
  batchNumber: string;
  type: "receive" | "dispense" | "adjust" | "expire";
  quantityDelta: number;
  reason: string | null;
  fromStockTake: boolean;
  correctsMovementId: string | null;
  actorName: string | null;
  occurredAt: Date;
  review: "awaiting" | "accepted" | "queried" | null;
}

const LEDGER_LIMIT = 200;

/** A drug's ledger, newest first. Pharmacist and admin only. */
export const drugLedger = defineService({
  action: "pharmacy.drug.ledger",
  input: z.object({ drugId: z.uuid() }),
  permission: { resource: "stock", action: "read" },
  async run({ tx, input, ctx }): Promise<Outcome<{ entries: LedgerEntry[]; truncated: boolean }>> {
    if (!seesStockDetail(ctx)) return fail("availability_only", "pharmacy.error.availabilityOnly");
    const drug = await tx.drug.findUnique({ where: { id: input.drugId }, select: { id: true } });
    if (!drug) return fail("not_found", "pharmacy.error.drugNotFound");
    const rows = await tx.stockMovement.findMany({
      where: { drugId: input.drugId },
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
      take: LEDGER_LIMIT + 1,
      include: { batch: { select: { batchNumber: true } }, review: { select: { outcome: true } } },
    });
    const users = await tx.user.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.actorId))] } },
      select: { id: true, displayName: true },
    });
    const nameOf = new Map(users.map((u) => [u.id, u.displayName]));
    const entries = rows.slice(0, LEDGER_LIMIT).map(
      (r): LedgerEntry => ({
        movementId: r.id,
        batchId: r.batchId,
        batchNumber: r.batch.batchNumber,
        type: r.type,
        quantityDelta: r.quantityDelta,
        reason: r.reason,
        fromStockTake: r.stockTakeId !== null,
        correctsMovementId: r.correctsMovementId,
        actorName: nameOf.get(r.actorId) ?? null,
        occurredAt: r.occurredAt,
        review: r.requiresReview ? (r.review?.outcome ?? "awaiting") : null,
      }),
    );
    return ok({ entries, truncated: rows.length > LEDGER_LIMIT });
  },
  audit: { resourceType: "drug", resourceId: (input) => input.drugId },
});
