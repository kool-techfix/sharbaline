import { describe, expect, it } from "vitest";
import { autosaveReducer, autosaveStatus, initialAutosave, needsLocalCopy, needsSave, type AutosaveEvent, type AutosaveState } from "./autosave";

const at = new Date("2026-12-01T09:00:00Z");
const run = (events: AutosaveEvent[], from: AutosaveState = initialAutosave()) => events.reduce(autosaveReducer, from);

describe("autosave", () => {
  it("starts unchanged, or saved when a draft was restored", () => {
    expect(autosaveStatus(initialAutosave())).toBe("unchanged");
    expect(autosaveStatus(initialAutosave(at))).toBe("saved");
    expect(needsSave(initialAutosave())).toBe(false);
  });

  it("an edit is pending until its save is confirmed", () => {
    const edited = run([{ type: "edit" }]);
    expect(autosaveStatus(edited)).toBe("pending");
    expect(needsSave(edited)).toBe(true);

    const sending = autosaveReducer(edited, { type: "send" });
    expect(autosaveStatus(sending)).toBe("saving");
    expect(needsSave(sending)).toBe(false);

    const saved = autosaveReducer(sending, { type: "saved", revision: sending.sending!, at });
    expect(autosaveStatus(saved)).toBe("saved");
    expect(saved.savedAt).toEqual(at);
    expect(needsSave(saved)).toBe(false);
  });

  it("an edit made while a save is in flight still needs saving afterwards", () => {
    const sending = run([{ type: "edit" }, { type: "send" }]);
    const sentRevision = sending.sending!;
    const typedMore = autosaveReducer(sending, { type: "edit" });
    const saved = autosaveReducer(typedMore, { type: "saved", revision: sentRevision, at });
    expect(autosaveStatus(saved)).toBe("pending");
    expect(needsSave(saved)).toBe(true);
  });

  it("a failed save shows as failed and is retried on the next attempt", () => {
    const failed = run([{ type: "edit" }, { type: "send" }, { type: "failed", error: "unreachable" }]);
    expect(autosaveStatus(failed)).toBe("failed");
    expect(failed.error).toBe("unreachable");
    expect(needsSave(failed)).toBe(true);

    const retried = run([{ type: "send" }], failed);
    const saved = autosaveReducer(retried, { type: "saved", revision: retried.sending!, at });
    expect(autosaveStatus(saved)).toBe("saved");
    expect(saved.error).toBeNull();
  });

  it("a stale confirmation never moves the saved revision backwards", () => {
    const state = { ...initialAutosave(), revision: 5, savedRevision: 5 };
    expect(autosaveReducer(state, { type: "saved", revision: 3, at }).savedRevision).toBe(5);
  });

  it("reset clears the pending work and the saved time", () => {
    const reset = run([{ type: "edit" }, { type: "edit" }, { type: "reset" }]);
    expect(needsSave(reset)).toBe(false);
    expect(autosaveStatus(reset)).toBe("unchanged");
  });

  it("shows typing as safe on this computer while the server can't be reached (D-041)", () => {
    const failed = run([{ type: "edit" }, { type: "send" }, { type: "failed", error: "unreachable" }]);
    expect(needsLocalCopy(failed)).toBe(true);
    const stored = autosaveReducer(failed, { type: "stored", revision: failed.revision });
    expect(autosaveStatus(stored)).toBe("local");
    expect(needsLocalCopy(stored)).toBe(false);
    // More typing that isn't stored yet is not safe anywhere.
    expect(autosaveStatus(autosaveReducer(stored, { type: "edit" }))).toBe("failed");
    // A refusal is never "saved locally": the server rejected it, so it needs attention.
    const refused = run([{ type: "edit" }, { type: "stored", revision: 1 }, { type: "send" }, { type: "failed", error: "refused" }]);
    expect(autosaveStatus(refused)).toBe("failed");
  });

  it("a revision the server already has needs no local copy", () => {
    const saved = run([{ type: "edit" }, { type: "send" }, { type: "saved", revision: 1, at }]);
    expect(needsLocalCopy(saved)).toBe(false);
    expect(autosaveReducer(saved, { type: "stored", revision: 0 }).storedRevision).toBe(0);
  });
});
