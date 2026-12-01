import { describe, expect, it } from "vitest";
import { initialsOf } from "./initials";

describe("initialsOf", () => {
  it("takes the first and last names", () => {
    expect(initialsOf("Amaka Okoye")).toBe("AO");
    expect(initialsOf("Ngozi Ada Eze")).toBe("NE");
  });

  it("skips a title", () => {
    expect(initialsOf("Dr. Chika Nwosu")).toBe("CN");
    expect(initialsOf("dr chika")).toBe("C");
  });

  it("handles one word, extra spaces, accents and an empty name", () => {
    expect(initialsOf("  Ọlá  ")).toBe("Ọ");
    expect(initialsOf("ṣade  ọlá")).toBe("ṢỌ");
    expect(initialsOf("")).toBe("");
  });
});
