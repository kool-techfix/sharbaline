import "server-only";
import { z } from "zod";
import type { Tx } from "@/server/db/tx";
import { defineService } from "@/server/kernel/define-service";
import { fail, ok, type Outcome } from "@/server/kernel/outcome";
import { name } from "./shared";

/*
 * The drug catalogue (M5a): drugs, their alternative group (who can stand in for whom, D-009) and
 * allergen groups (what a patient allergy is matched against when prescribing, D-005). Drugs are
 * never deleted; one no longer stocked is made inactive.
 */

const groupInput = z.object({ id: z.uuid(), name: name(120) });

async function nameTaken(tx: Tx, table: "drug_alternative_group" | "allergen_group", id: string, value: string) {
  const rows =
    table === "drug_alternative_group"
      ? await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM drug_alternative_group WHERE lower(btrim(name)) = lower(${value}) AND id <> ${id}::uuid`
      : await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM allergen_group WHERE lower(btrim(name)) = lower(${value}) AND id <> ${id}::uuid`;
  return rows.length > 0;
}

/** A group of drugs that can stand in for each other. Safe to call twice. */
export const createAlternativeGroup = defineService({
  action: "pharmacy.alternative_group.create",
  input: groupInput,
  permission: { resource: "stock", action: "create" },
  async run({ tx, input }): Promise<Outcome<{ groupId: string; alreadyCreated: boolean }>> {
    const existing = await tx.drugAlternativeGroup.findUnique({ where: { id: input.id }, select: { name: true } });
    if (existing) {
      if (existing.name !== input.name) return fail("id_conflict", "pharmacy.error.idConflict");
      return ok({ groupId: input.id, alreadyCreated: true });
    }
    if (await nameTaken(tx, "drug_alternative_group", input.id, input.name)) return fail("name_taken", "pharmacy.error.nameTaken");
    await tx.drugAlternativeGroup.create({ data: { id: input.id, name: input.name } });
    return ok({ groupId: input.id, alreadyCreated: false });
  },
  audit: { resourceType: "drug_alternative_group", resourceId: (input) => input.id },
});

/** An allergen group, e.g. "Penicillins". Safe to call twice. */
export const createAllergenGroup = defineService({
  action: "pharmacy.allergen_group.create",
  input: groupInput,
  permission: { resource: "stock", action: "create" },
  async run({ tx, input }): Promise<Outcome<{ groupId: string; alreadyCreated: boolean }>> {
    const existing = await tx.allergenGroup.findUnique({ where: { id: input.id }, select: { name: true } });
    if (existing) {
      if (existing.name !== input.name) return fail("id_conflict", "pharmacy.error.idConflict");
      return ok({ groupId: input.id, alreadyCreated: true });
    }
    if (await nameTaken(tx, "allergen_group", input.id, input.name)) return fail("name_taken", "pharmacy.error.nameTaken");
    await tx.allergenGroup.create({ data: { id: input.id, name: input.name } });
    return ok({ groupId: input.id, alreadyCreated: false });
  },
  audit: { resourceType: "allergen_group", resourceId: (input) => input.id },
});

export const drugFieldsSchema = z.object({
  genericName: name(120),
  brandName: z
    .string()
    .trim()
    .max(120)
    .nullish()
    .transform((v) => v || null),
  strength: name(40),
  form: name(40),
  dispensingUnit: name(40),
  alternativeGroupId: z
    .uuid()
    .nullish()
    .transform((v) => v ?? null),
  lowStockThreshold: z.number().int().min(0).max(1_000_000),
  allergenGroupIds: z.array(z.uuid()).max(20).default([]),
});

type DrugFields = z.output<typeof drugFieldsSchema>;

/** The reason the fields can't be saved, or null. Checks the groups exist and the drug is new. */
async function checkDrugFields(tx: Tx, drugId: string, fields: DrugFields): Promise<Outcome<never> | null> {
  if (fields.alternativeGroupId) {
    const group = await tx.drugAlternativeGroup.findUnique({ where: { id: fields.alternativeGroupId }, select: { id: true } });
    if (!group) return fail("group_not_found", "pharmacy.error.groupNotFound");
  }
  const allergenIds = [...new Set(fields.allergenGroupIds)];
  if (allergenIds.length > 0) {
    const found = await tx.allergenGroup.count({ where: { id: { in: allergenIds } } });
    if (found !== allergenIds.length) return fail("group_not_found", "pharmacy.error.groupNotFound");
  }
  const twins = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM drug
    WHERE lower(btrim(generic_name)) = lower(${fields.genericName})
      AND lower(btrim(coalesce(brand_name, ''))) = lower(${fields.brandName ?? ""})
      AND lower(btrim(strength)) = lower(${fields.strength})
      AND lower(btrim(form)) = lower(${fields.form})
      AND id <> ${drugId}::uuid`;
  if (twins.length > 0) return fail("drug_exists", "pharmacy.error.drugExists");
  return null;
}

/** The drug's own columns: allergen links live in drug_allergen. */
function drugData(fields: DrugFields): Omit<DrugFields, "allergenGroupIds"> {
  const { genericName, brandName, strength, form, dispensingUnit, alternativeGroupId, lowStockThreshold } = fields;
  return { genericName, brandName, strength, form, dispensingUnit, alternativeGroupId, lowStockThreshold };
}

/** Add a drug to the catalogue. Safe to call twice. */
export const createDrug = defineService({
  action: "pharmacy.drug.create",
  input: z.object({ id: z.uuid() }).extend(drugFieldsSchema.shape),
  permission: { resource: "stock", action: "create" },
  async run({ tx, input }): Promise<Outcome<{ drugId: string; alreadyCreated: boolean }>> {
    const { id, ...fields } = input;
    const existing = await tx.drug.findUnique({ where: { id }, select: { genericName: true, strength: true } });
    if (existing) {
      if (existing.genericName !== fields.genericName || existing.strength !== fields.strength) {
        return fail("id_conflict", "pharmacy.error.idConflict");
      }
      return ok({ drugId: id, alreadyCreated: true });
    }
    const problem = await checkDrugFields(tx, id, fields);
    if (problem) return problem;
    await tx.drug.create({ data: { id, ...drugData(fields) } });
    if (fields.allergenGroupIds.length > 0) {
      await tx.drugAllergen.createMany({
        data: [...new Set(fields.allergenGroupIds)].map((allergenGroupId) => ({ drugId: id, allergenGroupId })),
      });
    }
    return ok({ drugId: id, alreadyCreated: false });
  },
  audit: {
    resourceType: "drug",
    resourceId: (input) => input.id,
    metadata: (input) => ({ allergen_groups: input.allergenGroupIds.length }),
  },
});

/** Change a drug's details, groups, threshold, or whether it is still stocked. */
export const updateDrug = defineService({
  action: "pharmacy.drug.update",
  input: z.object({ drugId: z.uuid(), isActive: z.boolean() }).extend(drugFieldsSchema.shape),
  permission: { resource: "stock", action: "update" },
  async run({ tx, input }): Promise<Outcome<{ drugId: string; changed: string[] }>> {
    const { drugId, isActive, ...fields } = input;
    const current = await tx.drug.findUnique({
      where: { id: drugId },
      include: { allergens: { select: { allergenGroupId: true } } },
    });
    if (!current) return fail("not_found", "pharmacy.error.drugNotFound");
    const problem = await checkDrugFields(tx, drugId, fields);
    if (problem) return problem;

    const next = { ...drugData(fields), isActive };
    const changed: string[] = (Object.keys(next) as (keyof typeof next)[]).filter((key) => current[key] !== next[key]);
    const before = new Set(current.allergens.map((a) => a.allergenGroupId));
    const after = new Set(fields.allergenGroupIds);
    const allergensChanged = before.size !== after.size || [...after].some((id) => !before.has(id));
    if (allergensChanged) changed.push("allergenGroupIds");
    if (changed.length === 0) return ok({ drugId, changed });

    await tx.drug.update({ where: { id: drugId }, data: { ...next, updatedAt: new Date() } });
    if (allergensChanged) {
      await tx.drugAllergen.deleteMany({ where: { drugId, allergenGroupId: { notIn: [...after] } } });
      const added = [...after].filter((id) => !before.has(id));
      if (added.length > 0) await tx.drugAllergen.createMany({ data: added.map((allergenGroupId) => ({ drugId, allergenGroupId })) });
    }
    return ok({ drugId, changed });
  },
  audit: {
    resourceType: "drug",
    resourceId: (input) => input.drugId,
    metadata: (_input, value) => ({ changed: value?.changed.join(",") ?? null }),
  },
});
