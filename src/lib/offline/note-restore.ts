import { NOTE_FIELDS, type NoteText } from "@/lib/domain/notes";

/*
 * Deciding what to do with a note draft found on this computer when the editor opens (D-041).
 */

/** What the editor keeps locally for a note: the text, and the server state it was typed on. */
export interface LocalNote {
  text: NoteText;
  /** The version the edit started from. */
  baseVersionId: string | null;
  /** When the server's draft was last saved, as this editor knew it (ISO), or null for none. */
  serverDraftAt: string | null;
}

export type RestoreDecision =
  /** Nothing usable here, or it says the same as the server: drop it. */
  | "discard"
  /** Typed on top of exactly what the server has now: carry on from it. */
  | "restore"
  /** The server's draft or note changed since: let the doctor choose. */
  | "ask";

export function decideRestore(
  local: LocalNote,
  server: { baseVersionId: string | null; draftSavedAt: Date | null; text: NoteText },
): RestoreDecision {
  if (NOTE_FIELDS.every((key) => local.text[key] === server.text[key])) return "discard";
  const sameBase = local.baseVersionId === server.baseVersionId;
  const sameDraft = local.serverDraftAt === (server.draftSavedAt ? new Date(server.draftSavedAt).toISOString() : null);
  return sameBase && sameDraft ? "restore" : "ask";
}

/** A value read back from storage is what we wrote; check its shape anyway before using it. */
export function isLocalNote(value: unknown): value is LocalNote {
  if (typeof value !== "object" || value === null) return false;
  const note = value as Partial<LocalNote>;
  const text = note.text as Partial<Record<string, unknown>> | undefined;
  return (
    typeof text === "object" &&
    text !== null &&
    NOTE_FIELDS.every((key) => typeof text[key] === "string") &&
    (note.baseVersionId === null || typeof note.baseVersionId === "string") &&
    (note.serverDraftAt === null || typeof note.serverDraftAt === "string")
  );
}
