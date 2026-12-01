"use server";

import { actAsCaller, type ActionResult } from "@/server/http/action-result";
import { discardNoteDraft, saveNote, saveNoteDraft, type NoteFields } from "@/server/services/clinical/notes";
import { closeVisit, openVisit, takeVisit } from "@/server/services/clinical/visits";
import { searchPatients, type SearchResult } from "@/server/services/patients/records";
import { getLocalDraftKey } from "@/server/services/auth/local-draft-key";

/*
 * Doctor actions (M3, D-037, D-040); allergy actions are shared with nurses in
 * _components/clinical/actions.ts. Every export here is a public endpoint: each acts as the
 * signed-in caller, and the service checks the role, validates, audits and runs in a transaction.
 * Ids are generated in the browser, so a retry after a dropped connection is the same request.
 */

export async function search(input: { query: string }): Promise<ActionResult<SearchResult>> {
  return actAsCaller((ctx) => searchPatients(ctx, input), (value) => value);
}

/**
 * Start seeing a patient: open a visit, or join the one already open and take it. Two calls, each
 * idempotent: if the second fails, the visit is open but not yet taken, and a retry finishes it
 * (D-040).
 */
export async function seePatient(input: {
  id: string;
  patientId: string;
  visitType: "outpatient" | "follow_up" | "emergency";
}): Promise<ActionResult<{ visitId: string; joined: boolean }>> {
  const opened = await actAsCaller((ctx) => openVisit(ctx, input), (value) => value);
  if (!opened.ok || !opened.data.alreadyOpen) {
    return opened.ok ? { ok: true, data: { visitId: opened.data.visitId, joined: false } } : opened;
  }
  const { visitId } = opened.data;
  const taken = await actAsCaller((ctx) => takeVisit(ctx, { visitId, patientId: input.patientId }), () => null);
  return taken.ok ? { ok: true, data: { visitId, joined: true } } : taken;
}

export async function saveNoteVersion(input: {
  id: string;
  visitId: string;
  patientId: string;
  parentVersionId: string | null;
  fields: NoteFields;
}): Promise<ActionResult<{ versionNo: number; isConflict: boolean }>> {
  return actAsCaller(
    (ctx) => saveNote(ctx, input),
    (value) => ({ versionNo: value.versionNo, isConflict: value.isConflict }),
  );
}

export async function autosaveNoteDraft(input: {
  visitId: string;
  patientId: string;
  baseVersionId: string | null;
  fields: NoteFields;
}): Promise<ActionResult<{ savedAt: Date }>> {
  return actAsCaller((ctx) => saveNoteDraft(ctx, input), (value) => value);
}

export async function discardDraft(input: { visitId: string; patientId: string }): Promise<ActionResult<{ discarded: boolean }>> {
  return actAsCaller((ctx) => discardNoteDraft(ctx, input), (value) => value);
}

export async function finishVisit(input: { visitId: string; patientId: string }): Promise<ActionResult<{ alreadyClosed: boolean }>> {
  return actAsCaller((ctx) => closeVisit(ctx, input), (value) => value);
}

/**
 * The key for this computer's encrypted local drafts (D-041). The browser keeps it in memory
 * only; null when there is none to give (e.g. a session without a device).
 */
export async function localDraftKey(): Promise<{ key: string; userId: string } | null> {
  const result = await actAsCaller((ctx) => getLocalDraftKey(ctx, {}), (value) => ({ key: value.key, userId: value.userId }));
  return result.ok ? result.data : null;
}
