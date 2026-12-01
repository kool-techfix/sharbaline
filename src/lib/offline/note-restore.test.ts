import { describe, expect, it } from "vitest";
import { emptyNote } from "@/lib/domain/notes";
import { decideRestore, isLocalNote, type LocalNote } from "./note-restore";

const savedAt = new Date("2026-12-01T09:00:00Z");
const server = { baseVersionId: "v1", draftSavedAt: savedAt, text: { ...emptyNote(), plan: "Rest" } };
const local = (overrides: Partial<LocalNote> = {}): LocalNote => ({
  text: { ...emptyNote(), plan: "Rest and fluids" },
  baseVersionId: "v1",
  serverDraftAt: savedAt.toISOString(),
  ...overrides,
});

describe("decideRestore", () => {
  it("restores typing done on top of exactly what the server has", () => {
    expect(decideRestore(local(), server)).toBe("restore");
    expect(decideRestore(local({ serverDraftAt: null }), { ...server, draftSavedAt: null })).toBe("restore");
  });

  it("drops a copy that says the same as the server", () => {
    expect(decideRestore(local({ text: server.text }), server)).toBe("discard");
  });

  it("asks when the server's draft or note moved on meanwhile", () => {
    expect(decideRestore(local({ serverDraftAt: "2026-12-01T08:00:00.000Z" }), server)).toBe("ask");
    expect(decideRestore(local({ baseVersionId: null }), server)).toBe("ask");
    expect(decideRestore(local(), { ...server, draftSavedAt: null })).toBe("ask");
  });
});

describe("isLocalNote", () => {
  it("accepts what the editor writes and nothing else", () => {
    expect(isLocalNote(local())).toBe(true);
    expect(isLocalNote({ ...local(), text: { plan: "x" } })).toBe(false);
    expect(isLocalNote({ ...local(), baseVersionId: 3 })).toBe(false);
    expect(isLocalNote(null)).toBe(false);
  });
});
