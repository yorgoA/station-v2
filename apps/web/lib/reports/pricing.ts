import type { SupabaseClient } from "@supabase/supabase-js";

export type AmpereTier = { amp: number; price: number };
export type MonthlyTariff = { monthKey: string; kwhPrice: number };

export type BillingTypeKey = "metered" | "amp-only" | "both" | "fixed-monthly" | "free";

/**
 * Exact match, else the highest tier at or below the given amp, else the
 * smallest tier available. Mirrors get_ampere_price() in db/schema.sql —
 * keep both in sync if this changes.
 */
export function resolveAmperePrice(tiers: AmpereTier[], subscribedAmpere: number): number | null {
  if (!tiers.length) return null;
  const sorted = [...tiers].sort((a, b) => a.amp - b.amp);
  const exact = sorted.find((tier) => tier.amp === subscribedAmpere);
  if (exact) return exact.price;
  const lower = sorted.filter((tier) => tier.amp <= subscribedAmpere);
  return lower.length > 0 ? lower[lower.length - 1].price : sorted[0].price;
}

export async function getAllAmpereTiers(supabase: SupabaseClient): Promise<AmpereTier[]> {
  const { data, error } = await supabase
    .from("ampere_price_tiers")
    .select("amp, price")
    .order("amp", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({ amp: row.amp as number, price: Number(row.price) }));
}

export async function getAmperePriceForTier(
  supabase: SupabaseClient,
  subscribedAmpere: number
): Promise<number | null> {
  const tiers = await getAllAmpereTiers(supabase);
  return resolveAmperePrice(tiers, subscribedAmpere);
}

export async function getAllMonthlyTariffs(supabase: SupabaseClient): Promise<MonthlyTariff[]> {
  const { data, error } = await supabase
    .from("monthly_kwh_tariffs")
    .select("month_key, kwh_price")
    .order("month_key", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({ monthKey: row.month_key as string, kwhPrice: Number(row.kwh_price) }));
}

/**
 * Returns null (not a fallback constant) when no price has been entered for
 * that month yet — a missing price must be visible, never silently guessed.
 */
export async function getKwhPriceForMonth(
  supabase: SupabaseClient,
  monthKey: string
): Promise<number | null> {
  const { data, error } = await supabase
    .from("monthly_kwh_tariffs")
    .select("kwh_price")
    .eq("month_key", monthKey)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? Number(data.kwh_price) : null;
}

export type BillAmountInput = {
  billingTypeKey: BillingTypeKey;
  isFreeCustomer: boolean;
  consumptionKwh: number;
  subscribedAmpere: number | null;
  fixedMonthlyAmount: number | null;
  ampereTierPrice: number | null;
  kwhPrice: number | null;
  /** Customer discount: fixed amount (LBP). */
  discountValue?: number;
  /** Customer discount: percentage of the subtotal, 0-100. */
  discountPercent?: number;
  /** Round totals up to this step (e.g. 1000), or null/undefined for no rounding. */
  roundingStep?: number | null;
};

export type BillAmountResult = {
  /** What the customer owes. */
  amount: number;
  /** Before rounding and discount. */
  subtotal: number;
  discount: number;
  ampereSnapshot: number | null;
  kwhSnapshot: number | null;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Subtotal -> discount and total, the way Hewis computes it (checked on 13,082
 * real Hewis invoices, see scripts/hewis-parity.ts):
 *   discount = value + subtotal x percent / 100  (percent of the unrounded subtotal)
 *   no rounding: total = max(0, subtotal - discount)
 *   rounding:    x = max(0, roundUp(subtotal) - discount)
 *                total = x when x < step (kept as is), else roundUp(x)
 * Mirrors bill_total_with_discount() in db/schema.sql: keep both in sync.
 */
export function applyDiscountAndRounding(input: {
  subtotal: number;
  discountValue?: number;
  discountPercent?: number;
  roundingStep?: number | null;
}): { discount: number; total: number } {
  const discount = round2((input.discountValue ?? 0) + (input.subtotal * (input.discountPercent ?? 0)) / 100);
  const step = input.roundingStep;
  if (step == null) {
    return { discount, total: Math.max(0, round2(input.subtotal - discount)) };
  }
  // Integer cents avoid float noise before rounding up (e.g. 23785520.0000001).
  const roundUp = (n: number) => Math.ceil(Math.round(n * 100) / 100 / step) * step;
  const left = Math.max(0, round2(roundUp(input.subtotal) - discount));
  return { discount, total: left < step ? left : roundUp(left) };
}

function subtotalFor(input: BillAmountInput): Omit<BillAmountResult, "amount" | "discount"> {
  switch (input.billingTypeKey) {
    case "metered": {
      if (input.kwhPrice == null) throw new Error("kWh price is required for metered billing.");
      return {
        subtotal: input.consumptionKwh * input.kwhPrice,
        ampereSnapshot: null,
        kwhSnapshot: input.kwhPrice
      };
    }
    case "amp-only": {
      if (input.ampereTierPrice == null) throw new Error("Ampere price is required for amp-only billing.");
      return { subtotal: input.ampereTierPrice, ampereSnapshot: input.ampereTierPrice, kwhSnapshot: null };
    }
    case "both": {
      if (input.ampereTierPrice == null) throw new Error("Ampere price is required for combined billing.");
      if (input.kwhPrice == null) throw new Error("kWh price is required for combined billing.");
      return {
        subtotal: input.ampereTierPrice + input.consumptionKwh * input.kwhPrice,
        ampereSnapshot: input.ampereTierPrice,
        kwhSnapshot: input.kwhPrice
      };
    }
    case "fixed-monthly":
      return { subtotal: input.fixedMonthlyAmount ?? 0, ampereSnapshot: null, kwhSnapshot: null };
    case "free":
      return { subtotal: 0, ampereSnapshot: null, kwhSnapshot: null };
    default:
      throw new Error(`Unknown billing type: ${input.billingTypeKey}`);
  }
}

/**
 * Pure calculation, single source of truth for both the approve_billing_batch()
 * SQL function (authoritative, DB-side) and any TS-side preview/report code.
 * Keep in sync with approve_billing_batch() in db/schema.sql if this changes.
 */
export function calculateBillAmount(input: BillAmountInput): BillAmountResult {
  if (input.isFreeCustomer) {
    return { amount: 0, subtotal: 0, discount: 0, ampereSnapshot: null, kwhSnapshot: null };
  }
  const base = subtotalFor(input);
  const { discount, total } = applyDiscountAndRounding({
    subtotal: base.subtotal,
    discountValue: input.discountValue,
    discountPercent: input.discountPercent,
    roundingStep: input.roundingStep
  });
  return { ...base, subtotal: round2(base.subtotal), discount, amount: total };
}
