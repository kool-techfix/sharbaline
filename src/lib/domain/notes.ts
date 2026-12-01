/*
 * Consultation note fields (scope §5 M3, D-037). The server schema and the doctor's editor both
 * read them from here, so the form checks the same limits before the round trip.
 */

export const NOTE_FIELDS = ["presentingComplaint", "history", "examination", "diagnosisText", "plan"] as const;
export type NoteField = (typeof NOTE_FIELDS)[number];

/** Longest text a single field may hold. */
export const NOTE_FIELD_MAX = 10_000;

/** The editor's working copy: every field as typed, empty string for nothing. */
export type NoteText = Record<NoteField, string>;

export const emptyNote = (): NoteText => ({ presentingComplaint: "", history: "", examination: "", diagnosisText: "", plan: "" });

/** From a saved version or draft (null = not given) to the editor's working copy. */
export function toNoteText(fields: Record<NoteField, string | null> | null | undefined): NoteText {
  const text = emptyNote();
  if (!fields) return text;
  for (const key of NOTE_FIELDS) text[key] = fields[key] ?? "";
  return text;
}

/** From the working copy to what the server stores: trimmed, empty means "not given". */
export function toNoteFields(text: NoteText): Record<NoteField, string | null> {
  const fields = {} as Record<NoteField, string | null>;
  for (const key of NOTE_FIELDS) fields[key] = text[key].trim() || null;
  return fields;
}

/** A note needs something in at least one field to be saved as a version. */
export const isBlankNote = (text: NoteText) => NOTE_FIELDS.every((key) => text[key].trim() === "");

/** Fields over the length limit, in display order. */
export const overLongFields = (text: NoteText) => NOTE_FIELDS.filter((key) => text[key].trim().length > NOTE_FIELD_MAX);
