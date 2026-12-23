/**
 * Number display helpers. One place so every screen groups digits the same way:
 * a plain space every 3 digits (1234567 -> "1 234 567"), never a "$", and LBP
 * amounts with no minor unit (Lebanon doesn't bill fractions of a pound).
 */

export function formatNumber(value: number | null | undefined, opts?: { maxDecimals?: number }): string {
  const n = Number.isFinite(Number(value)) ? Number(value) : 0;
  const maxDecimals = opts?.maxDecimals ?? 0;
  const fixed = n.toFixed(maxDecimals);
  const negative = fixed.startsWith("-");
  const [intPart, decPart = ""] = (negative ? fixed.slice(1) : fixed).split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  const trimmedDec = decPart.replace(/0+$/, "");
  return `${negative ? "-" : ""}${grouped}${trimmedDec ? `.${trimmedDec}` : ""}`;
}

/** Money, always LBP: 1234567 -> "1 234 567 LBP". */
export function formatLbp(value: number | null | undefined): string {
  return `${formatNumber(value)} LBP`;
}

/** LBP into dollars at a rate (LBP for 1 USD). 0 when the rate cannot be used. */
export function lbpToUsd(lbp: number | null | undefined, rate: number): number {
  const n = Number.isFinite(Number(lbp)) ? Number(lbp) : 0;
  return rate > 0 ? n / rate : 0;
}

/**
 * Dollars for reading at a glance: whole dollars from 100 up, cents below.
 * usdDigits(1366.4) -> "1 366", usdDigits(34.5) -> "34.5".
 */
export function usdDigits(value: number | null | undefined): string {
  const n = Number.isFinite(Number(value)) ? Number(value) : 0;
  return formatNumber(n, { maxDecimals: Math.abs(n) < 100 ? 2 : 0 });
}

/** Dollars with their unit: 1366.4 -> "1 366 USD". */
export function formatUsd(value: number | null | undefined): string {
  return `${usdDigits(value)} USD`;
}

/** Energy: 5443.2 -> "5 443.2 kWh" (one decimal, trailing zero dropped). */
export function formatKwh(value: number | null | undefined): string {
  return `${formatNumber(value, { maxDecimals: 1 })} kWh`;
}

/** A share as a whole percentage between 0 and 100: percentOf(30, 120) -> 25. */
export function percentOf(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((part / whole) * 100)));
}
