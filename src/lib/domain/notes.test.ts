import { describe, expect, it } from "vitest";
import { emptyNote, isBlankNote, NOTE_FIELD_MAX, overLongFields, toNoteFields, toNoteText } from "./notes";

describe("note fields", () => {
  it("round-trips between saved fields and the editor's text", () => {
    const fields = { presentingComplaint: "Fever", history: null, examination: null, diagnosisText: "Malaria", plan: null };
    const text = toNoteText(fields);
    expect(text.history).toBe("");
    expect(toNoteFields(text)).toEqual(fields);
  });

  it("trims, and treats whitespace as not given", () => {
    const text = { ...emptyNote(), plan: "  Review in 3 days  ", history: "   " };
    expect(toNoteFields(text)).toMatchObject({ plan: "Review in 3 days", history: null });
    expect(isBlankNote({ ...emptyNote(), history: "  " })).toBe(true);
    expect(isBlankNote(text)).toBe(false);
  });

  it("flags fields over the limit", () => {
    expect(overLongFields({ ...emptyNote(), examination: "x".repeat(NOTE_FIELD_MAX + 1) })).toEqual(["examination"]);
    expect(overLongFields({ ...emptyNote(), examination: "x".repeat(NOTE_FIELD_MAX) })).toEqual([]);
  });
});
