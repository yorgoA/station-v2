/**
 * Which billing types are priced on metered consumption, and therefore need a
 * monthly counter reading + one counter photo captured during billing entry.
 *
 * The other real types are flat monthly charges -- the same amount every month
 * regardless of the meter -- so billing entry collects no reading, no photo,
 * and no consumption for them:
 *   - `fixed-monthly` : a set `customers.fixed_monthly_amount`
 *   - `amp-only`      : the customer's ampere-tier price
 *
 * `free` customers (the `is_free_customer` flag) still have a meter: a reading
 * can be entered to follow their consumption, but it is never required and the
 * bill is always 0. See `isReadingComplete`.
 */
export const METER_READING_BILLING_TYPES = ["metered", "both"] as const;

export function billingTypeNeedsMeterReading(billingType: string | null | undefined): boolean {
  return (METER_READING_BILLING_TYPES as readonly string[]).includes(String(billingType ?? ""));
}

type ReadingRow = {
  billingType: string;
  isFreeCustomer: boolean;
  previousCounter: number;
  newCounter?: number;
  counterImageName?: string;
};

/** A free customer's meter that was not read this month: valid, and left out of the batch. */
export function isFreeWithoutReading(row: ReadingRow): boolean {
  return (
    row.isFreeCustomer && (!billingTypeNeedsMeterReading(row.billingType) || row.newCounter === undefined)
  );
}

export function isReadingComplete(row: ReadingRow): boolean {
  if (!billingTypeNeedsMeterReading(row.billingType) || isFreeWithoutReading(row)) return true;
  return (
    row.newCounter !== undefined && row.newCounter >= row.previousCounter && Boolean(row.counterImageName)
  );
}
