import { describe, expect, it } from "vitest";
import { base64ToBytes, importDraftKey, open, seal } from "./crypto";

const keyFrom = (fill: number) => importDraftKey(new Uint8Array(32).fill(fill));

describe("local draft encryption", () => {
  it("round-trips a value in its own slot", async () => {
    const key = await keyFrom(1);
    const sealed = await seal(key, "u:note:v", { text: "Fever for three days" });
    expect(await open(key, "u:note:v", sealed)).toEqual({ text: "Fever for three days" });
  });

  it("stores nothing readable", async () => {
    const sealed = await seal(await keyFrom(1), "u:note:v", { text: "Fever for three days" });
    expect(new TextDecoder().decode(sealed.data)).not.toContain("Fever");
  });

  it("uses a fresh IV every time", async () => {
    const key = await keyFrom(1);
    const a = await seal(key, "s", "same");
    const b = await seal(key, "s", "same");
    expect(a.iv).not.toEqual(b.iv);
    expect(a.data).not.toEqual(b.data);
  });

  it("won't open with another key, in another slot, or after tampering", async () => {
    const key = await keyFrom(1);
    const sealed = await seal(key, "u:note:v1", { text: "x" });
    expect(await open(await keyFrom(2), "u:note:v1", sealed)).toBeNull();
    expect(await open(key, "u:note:v2", sealed)).toBeNull();
    const tampered = { iv: sealed.iv, data: sealed.data.slice() };
    tampered.data[0]! ^= 1;
    expect(await open(key, "u:note:v1", tampered)).toBeNull();
  });

  it("imports keys that can't be read back", async () => {
    const key = await keyFrom(1);
    expect(key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("raw", key)).rejects.toThrow();
  });

  it("decodes base64 keys", () => {
    expect(base64ToBytes(Buffer.from([1, 2, 255]).toString("base64"))).toEqual(new Uint8Array([1, 2, 255]));
  });
});
