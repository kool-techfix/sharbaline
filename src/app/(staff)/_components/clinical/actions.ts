"use server";

import { actAsCaller, type ActionResult } from "@/server/http/action-result";
import { changeAllergy, recordAllergy } from "@/server/services/clinical/allergies";

/*
 * Allergy actions, shared by the nurse and doctor screens (both may record and correct allergies,
 * scope §4.1). Every export here is a public endpoint: each acts as the signed-in caller, and the
 * service checks the role, validates, audits and runs in a transaction.
 */

export async function addAllergy(
  input:
    | {
        id: string;
        patientId: string;
        kind: "allergy";
        allergen: string;
        reaction: string | null;
        severity: "mild" | "moderate" | "severe" | "unknown";
      }
    | { id: string; patientId: string; kind: "no_known_allergies" },
): Promise<ActionResult<{ allergyId: string }>> {
  return actAsCaller((ctx) => recordAllergy(ctx, input), (value) => ({ allergyId: value.allergyId }));
}

export async function updateAllergy(input: {
  id: string;
  patientId: string;
  supersedesId: string;
  status: "active" | "resolved" | "entered_in_error";
  reason: string | null;
}): Promise<ActionResult<{ allergyId: string }>> {
  return actAsCaller((ctx) => changeAllergy(ctx, input), (value) => ({ allergyId: value.allergyId }));
}
