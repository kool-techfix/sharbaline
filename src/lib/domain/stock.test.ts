import { describe, expect, it } from "vitest";
import { addDays, availabilityOf, availableQuantity, isExpired, isExpiringSoon, stockTakeDifference } from "./stock";

describe("availabilityOf", () => {
  it("is out at zero, low at or below the threshold, in above it", () => {
    expect(availabilityOf(0, 10)).toBe("out");
    expect(availabilityOf(1, 10)).toBe("low");
    expect(availabilityOf(10, 10)).toBe("low");
    expect(availabilityOf(11, 10)).toBe("in");
  });

  it("with no threshold, any stock is in stock", () => {
    expect(availabilityOf(1, 0)).toBe("in");
    expect(availabilityOf(0, 0)).toBe("out");
  });
});

describe("expiry", () => {
  it("a batch is usable through its expiry date", () => {
    expect(isExpired("2027-03-31", "2027-03-31")).toBe(false);
    expect(isExpired("2027-03-31", "2027-04-01")).toBe(true);
  });

  it("adds days across month and year ends", () => {
    expect(addDays("2026-12-03", 90)).toBe("2027-03-03");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });

  it("expiring soon means within 90 days and not already expired", () => {
    expect(isExpiringSoon("2027-03-03", "2026-12-03")).toBe(true);
    expect(isExpiringSoon("2027-03-04", "2026-12-03")).toBe(false);
    expect(isExpiringSoon("2026-12-03", "2026-12-03")).toBe(true);
    expect(isExpiringSoon("2026-12-02", "2026-12-03")).toBe(false);
  });
});

describe("stock arithmetic", () => {
  it("counts only unexpired batches as available (D-006)", () => {
    const batches = [
      { expiryDate: "2026-12-02", quantityOnHand: 40 },
      { expiryDate: "2026-12-03", quantityOnHand: 5 },
      { expiryDate: "2027-06-30", quantityOnHand: 20 },
    ];
    expect(availableQuantity(batches, "2026-12-03")).toBe(25);
    expect(availableQuantity([], "2026-12-03")).toBe(0);
  });

  it("a stock-take difference is counted minus what was held when counted", () => {
    expect(stockTakeDifference(95, 100)).toBe(-5);
    expect(stockTakeDifference(100, 100)).toBe(0);
    expect(stockTakeDifference(12, 0)).toBe(12);
  });
});
