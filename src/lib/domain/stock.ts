/*
 * Stock rules shared by the pharmacy services and screens (M5a; D-006, D-042). Quantities are
 * whole dispensing units. Dates are hospital calendar dates as "YYYY-MM-DD", so comparing them
 * as strings compares them as dates.
 */

/** "Expiring soon" alert window (scope §5.1 M5). */
export const EXPIRY_WARNING_DAYS = 90;

export type Availability = "in" | "low" | "out";

/**
 * What a doctor sees when prescribing. Only unexpired stock counts (D-006); at or below the
 * drug's threshold is low.
 */
export function availabilityOf(available: number, lowStockThreshold: number): Availability {
  if (available <= 0) return "out";
  return available <= lowStockThreshold ? "low" : "in";
}

/** A batch is usable through its expiry date and expired from the day after. */
export function isExpired(expiryDate: string, today: string): boolean {
  return expiryDate < today;
}

/** The date `days` after `date`, both "YYYY-MM-DD". */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Not yet expired, but will be within the warning window. */
export function isExpiringSoon(expiryDate: string, today: string, days = EXPIRY_WARNING_DAYS): boolean {
  return !isExpired(expiryDate, today) && expiryDate <= addDays(today, days);
}

/**
 * The adjustment a stock-take count calls for. Measured against what the system held when the
 * batch was counted, so dispensing between counting and completing isn't mistaken for a loss.
 */
export function stockTakeDifference(counted: number, expectedWhenCounted: number): number {
  return counted - expectedWhenCounted;
}

export interface BatchStock {
  expiryDate: string;
  quantityOnHand: number;
}

/** Units that can be dispensed: unexpired batches only. */
export function availableQuantity(batches: readonly BatchStock[], today: string): number {
  return batches.reduce((sum, b) => (isExpired(b.expiryDate, today) ? sum : sum + b.quantityOnHand), 0);
}
