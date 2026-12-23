import type { SupabaseClient } from "@supabase/supabase-js";
import { billingTypeNeedsMeterReading } from "./billing-types";
import { parseMeterPhotoRef } from "./meter-photos";
import {
  calculateBillAmount,
  getAllAmpereTiers,
  getKwhPriceForMonth,
  resolveAmperePrice,
  type AmpereTier,
  type BillingTypeKey
} from "../reports/pricing";
import { readDollarRate } from "../settings/dollar-rate-store";
import { joined, money, num, readAll, unwrap, type Amount, type Joined } from "../today/rows";
import type {
  CheckBatchStatus,
  CheckRow,
  CheckTotals,
  ReadingFlag,
  ReadingsCheck
} from "../types/readings-check";

/**
 * The manager's check of a month's readings before the bills are posted.
 *
 * Instead of approving every line, the manager sees the few that are unusual.
 * Nothing is priced differently here: each bill is worked out by
 * calculateBillAmount(), the same rule approve_billing_batch() applies when the
 * bills are posted.
 */

/** What makes a reading worth a look. Change the numbers here only. */
export const CHECK_RULES = {
  /** A customer's usual consumption is the middle value of this many months before. */
  usualMonths: 3,
  /** Far from usual: this many times more, or this many times less... */
  farTimes: 3,
  /** ...and at least this many kWh apart, so a small meter going from 5 to 20 kWh is left alone. */
  farMinKwh: 50
} as const;

const MONITOR_PREFIX = "M-";

/** "2026-11" -> "2026-10". A month key is a plain calendar month. */
export function monthBefore(monthKey: string, back = 1): string {
  const [year, month] = monthKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1 - back, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function middleValue(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Is this consumption unusual for a paying customer with a meter?
 * `usualKwh` is null when the customer has no earlier bill.
 */
export function unusualConsumption(
  kwh: number,
  usualKwh: number | null
): "no_consumption" | "far_above" | "far_below" | null {
  // Nothing consumed: worth a look, unless nothing is what this customer usually consumes.
  if (kwh <= 0) return usualKwh === 0 ? null : "no_consumption";
  if (usualKwh === null) return null;
  if (Math.abs(kwh - usualKwh) < CHECK_RULES.farMinKwh) return null;
  if (kwh >= usualKwh * CHECK_RULES.farTimes) return "far_above";
  if (kwh * CHECK_RULES.farTimes <= usualKwh) return "far_below";
  return null;
}

type BatchRow = {
  id: string;
  month_key: string;
  status: CheckBatchStatus;
  manager_note: string | null;
  submitted_at: string | null;
  submitted_by_user_id: string | null;
  reviewed_at: string | null;
  region_id: string;
  regions: Joined<{ code: string; name: string }>;
};

type ItemCustomer = {
  customer_number: string | null;
  full_name: string | null;
  subscribed_ampere: number | null;
  fixed_monthly_amount: Amount;
  discount_value: Amount;
  discount_percent: Amount;
};

type ItemRow = {
  id: string;
  customer_id: string;
  previous_counter: Amount;
  new_counter: Amount;
  consumption_kwh: Amount;
  counter_image_url: string | null;
  billing_type_id_snapshot: string | null;
  is_free_customer_snapshot: boolean | null;
  proposed_fixed_monthly_amount: Amount;
  proposed_fixed_monthly_note: string | null;
  proposed_fixed_monthly_decision: "approved" | "rejected" | null;
  customers: Joined<ItemCustomer>;
};

type EarlierBillRow = {
  customer_id: string;
  month_key: string;
  consumption_kwh: Amount;
  amount: Amount;
  customers: Joined<{ is_free_customer: boolean | null }>;
};

type Prices = {
  kwhPrice: number | null;
  ampereTiers: AmpereTier[];
  roundingStep: number | null;
};

/** The bill one line gives, or what is missing on the customer to make it. */
function billOf(
  item: ItemRow,
  customer: ItemCustomer | null,
  billingType: string | null,
  prices: Prices
): { amount: number | null; notReady: string | null } {
  if (!billingType) return { amount: null, notReady: "No billing type on the customer" };
  if (item.is_free_customer_snapshot) return { amount: 0, notReady: null };

  const usesAmpere = billingType === "amp-only" || billingType === "both";
  const usesKwh = billingType === "metered" || billingType === "both";
  const ampere = customer?.subscribed_ampere ?? null;
  if (usesAmpere && ampere === null) return { amount: null, notReady: "No ampere set on the customer" };
  const ampereTierPrice =
    usesAmpere && ampere !== null ? resolveAmperePrice(prices.ampereTiers, ampere) : null;
  if (usesAmpere && ampereTierPrice === null) return { amount: null, notReady: "No ampere prices are set" };
  // Without the month's kWh price the bill is simply not known yet: the page asks for the price once.
  if (usesKwh && prices.kwhPrice === null) return { amount: null, notReady: null };

  const fixedMonthlyAmount =
    customer?.fixed_monthly_amount == null ? null : num(customer.fixed_monthly_amount);
  if (billingType === "fixed-monthly" && !(fixedMonthlyAmount !== null && fixedMonthlyAmount > 0)) {
    return { amount: 0, notReady: "No monthly amount set on the customer" };
  }

  try {
    const bill = calculateBillAmount({
      billingTypeKey: billingType as BillingTypeKey,
      isFreeCustomer: false,
      consumptionKwh: num(item.consumption_kwh),
      subscribedAmpere: ampere,
      fixedMonthlyAmount,
      ampereTierPrice,
      kwhPrice: prices.kwhPrice,
      discountValue: num(customer?.discount_value ?? 0),
      discountPercent: num(customer?.discount_percent ?? 0),
      roundingStep: prices.roundingStep
    });
    return { amount: bill.amount, notReady: null };
  } catch {
    return { amount: null, notReady: "This bill cannot be calculated" };
  }
}

/** The employee's own summary of what changed, kept in the note of each "sent for approval" step. */
function employeeChangesOf(notes: Array<string | null>): Map<string, string> {
  const marker = "EMPLOYEE_CHANGES:";
  const changes = new Map<string, string>();
  for (const note of notes) {
    const at = String(note ?? "").indexOf(marker);
    if (at < 0) continue;
    try {
      const parsed = JSON.parse(
        String(note)
          .slice(at + marker.length)
          .trim()
      ) as unknown;
      if (!Array.isArray(parsed)) continue;
      for (const change of parsed as Array<{ customerNumber?: string; summary?: string }>) {
        if (change?.customerNumber && change.summary) {
          changes.set(String(change.customerNumber).trim().toLowerCase(), String(change.summary));
        }
      }
    } catch {
      // A note that is not in the expected shape says nothing about changes.
    }
  }
  return changes;
}

const FLAG_ORDER: ReadingFlag[] = [
  "not_ready",
  "amount_change",
  "sent_back",
  "far_above",
  "no_consumption",
  "far_below"
];

/** Lines to look at first: what stops the posting, then the largest gaps from usual. */
function byWorthALook(a: CheckRow, b: CheckRow): number {
  if (a.flags.length === 0 || b.flags.length === 0) {
    if (a.flags.length !== b.flags.length) return a.flags.length === 0 ? 1 : -1;
    return a.customerNumber.localeCompare(b.customerNumber, undefined, { numeric: true });
  }
  const rank = (row: CheckRow) => Math.min(...row.flags.map((flag) => FLAG_ORDER.indexOf(flag)));
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  const gap = (row: CheckRow) => Math.abs(row.kwh - (row.usualKwh ?? 0));
  return gap(b) - gap(a);
}

/**
 * Everything the check page shows for one month and region. Null when the
 * batch does not exist. With `summaryOnly`, the lines themselves are left out.
 */
export async function buildReadingsCheck(
  supabase: SupabaseClient,
  batchId: string,
  options: { summaryOnly?: boolean } = {}
): Promise<ReadingsCheck | null> {
  const batchResult = await supabase
    .from("billing_batches")
    .select(
      "id, month_key, status, manager_note, submitted_at, submitted_by_user_id, reviewed_at, region_id, regions!inner(code, name)"
    )
    .eq("id", batchId)
    .limit(1);
  const batch = unwrap<BatchRow>("the month's readings", batchResult as never)[0];
  if (!batch) return null;

  const monthKey = batch.month_key;
  const lastMonthKey = monthBefore(monthKey);
  const earlierMonths = Array.from({ length: CHECK_RULES.usualMonths }, (_, index) =>
    monthBefore(monthKey, index + 1)
  );
  const posted = batch.status === "approved_posted";

  const [
    items,
    earlierBills,
    billingTypesResult,
    reviewsResult,
    eventsResult,
    settingsResult,
    submitterResult,
    ampereTiers,
    kwhPrice,
    dollarRate
  ] = await Promise.all([
    readAll<ItemRow>("the readings", (from, to) =>
      supabase
        .from("billing_batch_items")
        .select(
          "id, customer_id, previous_counter, new_counter, consumption_kwh, counter_image_url, billing_type_id_snapshot, is_free_customer_snapshot, proposed_fixed_monthly_amount, proposed_fixed_monthly_note, proposed_fixed_monthly_decision, customers!inner(customer_number, full_name, subscribed_ampere, fixed_monthly_amount, discount_value, discount_percent)"
        )
        .eq("batch_id", batchId)
        .order("id")
        .range(from, to)
    ),
    readAll<EarlierBillRow>("the earlier bills", (from, to) =>
      supabase
        .from("bills")
        .select("customer_id, month_key, consumption_kwh, amount, customers!inner(is_free_customer)")
        .eq("region_id", batch.region_id)
        .in("month_key", earlierMonths)
        .order("id")
        .range(from, to)
    ),
    supabase.from("billing_types").select("id, key"),
    supabase
      .from("billing_batch_item_reviews")
      .select("batch_item_id, decision, note")
      .eq("batch_id", batchId),
    supabase
      .from("billing_batch_events")
      .select("note")
      .eq("batch_id", batchId)
      .eq("to_status", "pending_review"),
    supabase.from("billing_settings").select("rounding_enabled, rounding_step").limit(1),
    batch.submitted_by_user_id
      ? supabase.from("app_users").select("display_name").eq("id", batch.submitted_by_user_id).limit(1)
      : Promise.resolve({ data: [], error: null }),
    getAllAmpereTiers(supabase),
    getKwhPriceForMonth(supabase, monthKey),
    readDollarRate(supabase)
  ]);

  const billingTypeById = new Map(
    unwrap<{ id: string; key: string }>("billing types", billingTypesResult).map((row) => [row.id, row.key])
  );
  const sentBackNoteByItemId = new Map(
    unwrap<{ batch_item_id: string; decision: string; note: string | null }>(
      "the manager's notes",
      reviewsResult
    )
      .filter((review) => review.decision === "changes_needed")
      .map((review) => [review.batch_item_id, review.note ?? ""])
  );
  const employeeChanges = employeeChangesOf(
    unwrap<{ note: string | null }>("the history", eventsResult).map((event) => event.note)
  );
  const settings = unwrap<{ rounding_enabled: boolean | null; rounding_step: number | null }>(
    "the rounding setting",
    settingsResult
  )[0];
  const prices: Prices = {
    kwhPrice,
    ampereTiers,
    roundingStep: settings?.rounding_enabled && settings.rounding_step ? Number(settings.rounding_step) : null
  };
  const submittedBy =
    unwrap<{ display_name: string | null }>("who sent the readings", submitterResult as never)[0]
      ?.display_name ?? null;

  // What each customer consumed in the months before, newest month first.
  const earlierByCustomer = new Map<string, Map<string, EarlierBillRow>>();
  const lastMonth: CheckTotals & { amount: number } = { bills: 0, kwh: 0, amount: 0 };
  let lastMonthHasBills = false;
  for (const bill of earlierBills) {
    const ofCustomer = earlierByCustomer.get(bill.customer_id) ?? new Map<string, EarlierBillRow>();
    ofCustomer.set(bill.month_key, bill);
    earlierByCustomer.set(bill.customer_id, ofCustomer);
    if (bill.month_key !== lastMonthKey) continue;
    lastMonthHasBills = true;
    const amount = num(bill.amount);
    if (amount > 0) lastMonth.bills += 1;
    lastMonth.amount += amount;
    if (!joined(bill.customers)?.is_free_customer) lastMonth.kwh += num(bill.consumption_kwh);
  }

  const totals: CheckTotals = { bills: 0, kwh: 0, amount: 0 };
  const rows: CheckRow[] = items.map((item) => {
    const customer = joined(item.customers);
    const customerNumber = customer?.customer_number ?? "";
    const billingType = billingTypeById.get(item.billing_type_id_snapshot ?? "") ?? null;
    const isFree = Boolean(item.is_free_customer_snapshot);
    const isMonitor = customerNumber.startsWith(MONITOR_PREFIX);
    const hasMeter = billingTypeNeedsMeterReading(billingType);
    const kwh = num(item.consumption_kwh);

    const earlier = earlierByCustomer.get(item.customer_id);
    const lastBill = earlier?.get(lastMonthKey) ?? null;
    const usualKwh = middleValue(
      earlierMonths.flatMap((month) => {
        const bill = earlier?.get(month);
        return bill ? [num(bill.consumption_kwh)] : [];
      })
    );

    const { amount, notReady } = billOf(item, customer, billingType, prices);
    const proposed =
      item.proposed_fixed_monthly_amount == null ? null : num(item.proposed_fixed_monthly_amount);
    const sentBackNote = sentBackNoteByItemId.get(item.id) ?? null;

    const flags: ReadingFlag[] = [];
    if (notReady) flags.push("not_ready");
    if (proposed !== null) flags.push("amount_change");
    if (sentBackNote !== null) flags.push("sent_back");
    // Free customers and monitor meters are never charged: their reading is optional.
    if (hasMeter && !isFree && !isMonitor) {
      const unusual = unusualConsumption(kwh, usualKwh);
      if (unusual) flags.push(unusual);
    }

    if (!isFree) totals.kwh += kwh;
    if (amount === null) totals.amount = null;
    else {
      if (amount > 0) totals.bills += 1;
      if (totals.amount !== null) totals.amount += amount;
    }

    return {
      itemId: item.id,
      customerNumber,
      customerName: customer?.full_name ?? "Unknown customer",
      billingType: billingType ?? "",
      hasMeter,
      isFree,
      isMonitor,
      previousCounter: num(item.previous_counter),
      newCounter: num(item.new_counter),
      kwh,
      lastMonthKwh: lastBill ? num(lastBill.consumption_kwh) : null,
      lastMonthAmount: lastBill ? num(lastBill.amount) : null,
      usualKwh,
      amount,
      photo: parseMeterPhotoRef(item.counter_image_url) ? String(item.counter_image_url) : "",
      flags,
      notReady,
      amountChange:
        proposed === null
          ? null
          : {
              current: num(customer?.fixed_monthly_amount ?? 0),
              proposed,
              note: item.proposed_fixed_monthly_note ?? "",
              decision: item.proposed_fixed_monthly_decision
            },
      sentBackNote,
      employeeChange: employeeChanges.get(customerNumber.trim().toLowerCase()) ?? null
    };
  });
  rows.sort(byWorthALook);

  // Once posted, the bills are what counts: their amounts are read, not worked out again.
  let shownTotals: CheckTotals = { ...totals, amount: totals.amount === null ? null : money(totals.amount) };
  if (posted) {
    const postedBills = await readAll<{
      amount: Amount;
      consumption_kwh: Amount;
      customers: Joined<{ is_free_customer: boolean | null }>;
    }>("the posted bills", (from, to) =>
      supabase
        .from("bills")
        .select("amount, consumption_kwh, customers!inner(is_free_customer)")
        .eq("billing_batch_id", batchId)
        .order("id")
        .range(from, to)
    );
    const sum = { bills: 0, kwh: 0, amount: 0 };
    for (const bill of postedBills) {
      const amount = num(bill.amount);
      if (amount > 0) sum.bills += 1;
      sum.amount += amount;
      if (!joined(bill.customers)?.is_free_customer) sum.kwh += num(bill.consumption_kwh);
    }
    shownTotals = { bills: sum.bills, kwh: sum.kwh, amount: money(sum.amount) };
  }

  const blocking = rows.filter(
    (row) => row.notReady !== null || (row.amountChange !== null && row.amountChange.decision === null)
  ).length;
  const region = joined(batch.regions);

  return {
    batch: {
      id: batch.id,
      monthKey,
      regionCode: region?.code ?? "",
      regionName: region?.name ?? region?.code ?? "",
      status: batch.status,
      submittedAt: batch.submitted_at,
      submittedBy,
      reviewedAt: batch.reviewed_at,
      managerNote: batch.manager_note
    },
    rules: { ...CHECK_RULES },
    kwhPrice,
    dollarRate: dollarRate.rate,
    lines: rows.length,
    flagged: rows.filter((row) => row.flags.length > 0).length,
    blocking,
    totals: shownTotals,
    lastMonth: lastMonthHasBills
      ? { ...lastMonth, amount: money(lastMonth.amount), monthKey: lastMonthKey }
      : null,
    rows: posted || options.summaryOnly ? [] : rows
  };
}
