/**
 * The station's dollar rate: how many LBP make 1 USD. It only serves to show
 * amounts in dollars on the screens; no bill or payment is calculated with it.
 */

/** Used until someone saves another rate. */
export const DEFAULT_DOLLAR_RATE = 87000;

/** Outside these a rate is a typing mistake (87 instead of 87 000). */
export const MIN_DOLLAR_RATE = 1000;
export const MAX_DOLLAR_RATE = 10_000_000;

export function isValidDollarRate(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= MIN_DOLLAR_RATE &&
    value <= MAX_DOLLAR_RATE
  );
}

export type DollarRate = {
  /** LBP for 1 USD. */
  rate: number;
  /** When it was last changed; null while it is still the starting value. */
  updatedAt: string | null;
};
