import { describe, expect, it } from "vitest";
import { autosaveReducer, autosaveStatus, initialAutosave, needsSave, type AutosaveEvent, type AutosaveState } from "./autosave";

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
});
