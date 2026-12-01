import { describe, expect, it } from "vitest";
import { importDraftKey } from "./crypto";
import { countUnsent, LOCAL_DRAFT_TTL_MS, LocalDraftStore, memoryStorage, slotFor } from "./draft-store";

const key = (fill: number) => importDraftKey(new Uint8Array(32).fill(fill));

describe("LocalDraftStore", () => {
  it("saves, loads and removes a draft per user, kind and record", async () => {
    const storage = memoryStorage();
    const store = new LocalDraftStore(storage, await key(1), "user-a");
    await store.save("note", "visit-1", { text: "a" });
    expect(await store.load("note", "visit-1")).toEqual({ text: "a" });
    expect(await store.load("note", "visit-2")).toBeNull();
    expect([...storage.entries.keys()]).toEqual([slotFor("user-a", "note", "visit-1")]);
    await store.remove("note", "visit-1");
    expect(storage.entries.size).toBe(0);
  });

  it("keeps only opaque ids in the clear", async () => {
    const storage = memoryStorage();
    await new LocalDraftStore(storage, await key(1), "user-a").save("note", "visit-1", { text: "Chest pain" });
    const entry = storage.entries.get(slotFor("user-a", "note", "visit-1"))!;
    expect(Object.keys(entry).sort()).toEqual(["data", "expiresAt", "iv", "slot", "userId"]);
    expect(new TextDecoder().decode(entry.data)).not.toContain("Chest");
  });

  it("drops an entry it can't open: a new key after sign-out or expiry", async () => {
    const storage = memoryStorage();
    await new LocalDraftStore(storage, await key(1), "user-a").save("note", "visit-1", { text: "a" });
    expect(await new LocalDraftStore(storage, await key(2), "user-a").load("note", "visit-1")).toBeNull();
    expect(storage.entries.size).toBe(0);
  });

  it("never shows one user's draft to another", async () => {
    const storage = memoryStorage();
    await new LocalDraftStore(storage, await key(1), "user-a").save("note", "visit-1", { text: "a" });
    expect(await new LocalDraftStore(storage, await key(1), "user-b").load("note", "visit-1")).toBeNull();
    // User A's entry is left alone: it's in another slot.
    expect(storage.entries.size).toBe(1);
  });

  it("expires entries a day after they were written", async () => {
    const storage = memoryStorage();
    let now = 1_000_000;
    const store = new LocalDraftStore(storage, await key(1), "user-a", () => now);
    await store.save("note", "visit-1", { text: "a" });
    await store.save("note", "visit-2", { text: "b" });
    now += LOCAL_DRAFT_TTL_MS;
    expect(await store.load("note", "visit-1")).toBeNull();
    expect(storage.entries.size).toBe(1);
    await store.purgeExpired();
    expect(storage.entries.size).toBe(0);
  });

  it("counts a user's unsent drafts for the sign-out warning", async () => {
    const storage = memoryStorage();
    await new LocalDraftStore(storage, await key(1), "user-a").save("note", "visit-1", {});
    await new LocalDraftStore(storage, await key(1), "user-a").save("note", "visit-2", {});
    await new LocalDraftStore(storage, await key(2), "user-b").save("note", "visit-1", {});
    expect(await countUnsent(storage, "user-a")).toBe(2);
    expect(await countUnsent(storage, "user-a", Date.now() + LOCAL_DRAFT_TTL_MS + 1)).toBe(0);
  });
});
