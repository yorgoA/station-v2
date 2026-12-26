import type { SupabaseClient } from "@supabase/supabase-js";
import { ENTRY_UNLOCK_DAY } from "../constants/months";
import { formatNumber } from "../format";
import { readDollarRate } from "../settings/dollar-rate-store";
import type { TodayAlert, TodayLateBillCustomer, TodaySummary } from "../types/today";
import { aLargeBill } from "./large-bill-rule";
import { readMonthFigures } from "./month-figures";
import { joined, money, num, readActiveRegions, readAll, unwrap, type Amount, type Joined } from "./rows";
import { addDays, addMonths, dayKeyInZone, daysBetween, startOfDayInZone } from "./station-day";

/**
 * Everything the /today page shows, read in one pass. Read-only: nothing here
 * writes, and no amount is recalculated -- money comes from the bills and
 * payments exactly as they were posted. The figures of the month itself come
 * from readMonthFigures(), which the manager home reads too.
 *
 * The page can be limited to one station: every figure and every alert is then
 * that station's only, read from the same rows, so the stations add up to the
 * page of all of them.
 */

type PaymentRow = { amount: Amount; created_at: string; customers: Joined<{ region_id: string }> };
type WaitingLogRow = {
  collected_amount: Amount;
  currency: string | null;
  scanned_at: string;
  region_id: string;
};
type BatchRow = {
  month_key: string;
  region_id: string;
  status: string;
  submitted_at: string | null;
  updated_at: string;
};
type TariffRow = { month_key: string };
type LargeBillRow = {
  customer_id: string;
  month_key: string;
  region_id: string;
  amount: Amount;
  remaining_amount: Amount;
  created_at: string;
  customers: Joined<{ customer_number: string | null; full_name: string | null }>;
};

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December"
];

/** "2026-11" -> "November", with the year only when it is not the current one. */
export function monthName(monthKey: string, todayKey: string): string {
  const [year, month] = monthKey.split("-").map(Number);
  const name = MONTH_NAMES[month - 1] ?? monthKey;
  return String(year) === todayKey.slice(0, 4) ? name : `${name} ${year}`;
}

/** "2026-12-18" -> "18 Dec". */
function shortDay(dayKey: string): string {
  const [, month, day] = dayKey.split("-").map(Number);
  return `${day} ${(MONTH_NAMES[month - 1] ?? "").slice(0, 3)}`;
}

function daysAgo(days: number): string {
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `${days} days ago`;
}

/**
 * The month whose readings are being entered on `todayKey`: the current month
 * from its 27th, otherwise the month before. Same rule as activeEntryMonthKey()
 * in lib/constants/months.ts, but on the station's calendar day instead of the
 * server's clock.
 */
export function entryMonthFor(todayKey: string): string {
  const monthKey = todayKey.slice(0, 7);
  return Number(todayKey.slice(8, 10)) >= ENTRY_UNLOCK_DAY ? monthKey : addMonths(monthKey, -1);
}

/** Days a collection can wait for the employee before it is raised as an alert. */
const COLLECTION_WAIT_ALERT_DAYS = 3;
/** Days a batch can wait for approval before the alert turns into a warning. */
const APPROVAL_WAIT_WARNING_DAYS = 3;
/** "Readings not sent yet" is only raised this close to the end of the entry window. */
const ENTRY_CLOSING_ALERT_DAYS = 7;
/** A bill above this many dollars is a large bill. */
const LARGE_BILL_USD = 50;
/** Printania's customers are bigger (a hotel, cafes), so its bar is higher. Keyed by station code. */
const LARGE_BILL_USD_BY_REGION: Record<string, number> = { printania: 500 };
/** Customers have until this day of the month to pay. */
const LATE_BILL_DUE_DAY = 10;

/**
 * The last day a bill can be paid without being late: the first 10th on or
 * after the day it was posted. A bill posted long after its month (a late
 * posting, or one loaded from the old system) does not get a fresh delay: it
 * is due on the 10th two months after its month at the latest, which is the
 * latest due day a bill posted on time can have.
 */
function billDueDayKey(monthKey: string, postedDayKey: string): string {
  const day = String(LATE_BILL_DUE_DAY).padStart(2, "0");
  const postedMonth = postedDayKey.slice(0, 7);
  const afterPosting =
    Number(postedDayKey.slice(8, 10)) <= LATE_BILL_DUE_DAY
      ? `${postedMonth}-${day}`
      : `${addMonths(postedMonth, 1)}-${day}`;
  const latest = `${addMonths(monthKey, 2)}-${day}`;
  return afterPosting < latest ? afterPosting : latest;
}

/**
 * @param options.regionCode  a station's code limits the page to it; anything else shows every station
 */
export async function buildTodaySummary(
  supabase: SupabaseClient,
  now: Date = new Date(),
  options: { regionCode?: string | null } = {}
): Promise<TodaySummary> {
  const todayKey = dayKeyInZone(now);
  const yesterdayKey = addDays(todayKey, -1);
  const weekStartKey = addDays(todayKey, -6);
  const weekStartIso = startOfDayInZone(weekStartKey).toISOString();
  const tomorrowStartIso = startOfDayInZone(addDays(todayKey, 1)).toISOString();
  const entryMonthKey = entryMonthFor(todayKey);

  const [
    regions,
    weekPayments,
    allWaitingLogs,
    latestBillResult,
    openBatchesResult,
    entryBatchesResult,
    allBillableCustomers,
    tariffs,
    dollarRateState
  ] = await Promise.all([
    readActiveRegions(supabase),
    // Only payments a person recorded in the app. Rows loaded from the old
    // system carry no recorder and the date of the load, not of the cash.
    readAll<PaymentRow>("payments", (from, to) =>
      supabase
        .from("payments")
        .select("id, amount, created_at, customers!inner(region_id)")
        .not("recorded_by_user_id", "is", null)
        .gte("created_at", weekStartIso)
        .lt("created_at", tomorrowStartIso)
        .order("id")
        .range(from, to)
    ),
    readAll<WaitingLogRow>("collector logs", (from, to) =>
      supabase
        .from("qr_collection_logs")
        .select("id, collected_amount, currency, scanned_at, region_id")
        .eq("status", "pending_employee_validation")
        .order("id")
        .range(from, to)
    ),
    supabase.from("bills").select("month_key").order("month_key", { ascending: false }).limit(1),
    supabase
      .from("billing_batches")
      .select("month_key, region_id, status, submitted_at, updated_at")
      .in("status", ["pending_review", "changes_requested"]),
    supabase.from("billing_batches").select("region_id, status").eq("month_key", entryMonthKey),
    readAll<{ region_id: string }>("customers", (from, to) =>
      supabase
        .from("customers")
        .select("id, region_id")
        .eq("status", "active")
        .eq("is_free_customer", false)
        .order("id")
        .range(from, to)
    ),
    // One row per month that has a kWh price.
    readAll<TariffRow>("monthly prices", (from, to) =>
      supabase.from("monthly_kwh_tariffs").select("month_key").order("month_key").range(from, to)
    ),
    readDollarRate(supabase)
  ]);

  const regionById = new Map(regions.map((region) => [region.id, region]));
  const regionName = (id: string) => regionById.get(id)?.name ?? "Unknown region";
  // One station only, when its code was asked for.
  const onlyRegion = regions.find((region) => region.code === options.regionCode) ?? null;
  const shownRegions = onlyRegion ? [onlyRegion] : regions;
  const inView = (regionId: string | null | undefined) => !onlyRegion || regionId === onlyRegion.id;

  const payments = weekPayments.filter((payment) => inView(joined(payment.customers)?.region_id));
  const waitingLogs = allWaitingLogs.filter((log) => inView(log.region_id));
  const billableCustomers = allBillableCustomers.filter((customer) => inView(customer.region_id));
  const billMonthKey =
    unwrap<{ month_key: string }>("latest bill month", latestBillResult)[0]?.month_key ?? null;
  const openBatches = unwrap<BatchRow>("open batches", openBatchesResult).filter((batch) =>
    inView(batch.region_id)
  );
  const entryBatches = unwrap<{ region_id: string; status: string }>(
    "entry month batches",
    entryBatchesResult
  ).filter((batch) => inView(batch.region_id));

  const waitingApprovalMonths = Array.from(
    new Set(openBatches.filter((batch) => batch.status === "pending_review").map((batch) => batch.month_key))
  );
  const pricedMonths = new Set(tariffs.map((row) => row.month_key));

  // LBP for 1 USD: the station's dollar rate, the one every screen shows dollars with.
  const dollarRate = dollarRateState.rate;

  // What makes a bill large, per station shown.
  const largeBillUsd = (regionId: string) =>
    LARGE_BILL_USD_BY_REGION[regionById.get(regionId)?.code ?? ""] ?? LARGE_BILL_USD;
  const lowestLargeBillUsd = onlyRegion
    ? largeBillUsd(onlyRegion.id)
    : Math.min(LARGE_BILL_USD, ...regions.map((region) => largeBillUsd(region.id)));
  const largeBillThresholds = shownRegions.map((region) => ({
    code: region.code,
    name: region.name,
    thresholdUsd: largeBillUsd(region.id)
  }));

  const [monthFigures, largeUnpaidBills, correctedResult] = await Promise.all([
    readMonthFigures(supabase, billMonthKey, regions, onlyRegion?.id),
    // Unpaid bills above the lowest dollar bar at the station's dollar rate;
    // each bill is then held against the bar of its own station.
    readAll<LargeBillRow>("large unpaid bills", (from, to) => {
      const query = supabase
        .from("bills")
        .select(
          "id, customer_id, month_key, region_id, amount, remaining_amount, created_at, customers!inner(customer_number, full_name)"
        )
        .gt("remaining_amount", 0)
        .gt("amount", lowestLargeBillUsd * dollarRate);
      return (onlyRegion ? query.eq("region_id", onlyRegion.id) : query).order("id").range(from, to);
    }),
    (() => {
      const query = supabase
        .from("qr_collection_logs")
        .select("id", { count: "exact", head: true })
        .eq("modified_by_employee", true)
        .gte("validated_by_employee_at", weekStartIso);
      return onlyRegion ? query.eq("region_id", onlyRegion.id) : query;
    })()
  ]);
  if (correctedResult.error) {
    throw new Error(`Summary: reading corrected collections failed: ${correctedResult.error.message}`);
  }
  const correctedCount = correctedResult.count ?? 0;

  // ---- cash --------------------------------------------------------------
  const totalByDay = new Map<string, number>();
  const todayByRegion = new Map<string, number>();
  let todayCount = 0;
  for (const payment of payments) {
    const dayKey = dayKeyInZone(new Date(payment.created_at));
    const amount = num(payment.amount);
    totalByDay.set(dayKey, (totalByDay.get(dayKey) ?? 0) + amount);
    if (dayKey !== todayKey) continue;
    todayCount += 1;
    const regionId = joined(payment.customers)?.region_id ?? "";
    todayByRegion.set(regionId, (todayByRegion.get(regionId) ?? 0) + amount);
  }
  const lastSevenDays = Array.from({ length: 7 }, (_, index) => {
    const dayKey = addDays(weekStartKey, index);
    return { dayKey, total: money(totalByDay.get(dayKey) ?? 0) };
  });

  let waitingLbp = 0;
  let waitingUsd = 0;
  let oldestWaitingDayKey: string | null = null;
  for (const log of waitingLogs) {
    if ((log.currency ?? "LBP").toUpperCase() === "USD") waitingUsd += num(log.collected_amount);
    else waitingLbp += num(log.collected_amount);
    const dayKey = dayKeyInZone(new Date(log.scanned_at));
    if (!oldestWaitingDayKey || dayKey < oldestWaitingDayKey) oldestWaitingDayKey = dayKey;
  }

  // ---- large bills still unpaid after their due day ------------------------
  type LateEntry = Omit<TodayLateBillCustomer, "daysLate"> & { firstDueDayKey: string };
  const lateByCustomer = new Map<string, LateEntry>();
  for (const bill of largeUnpaidBills) {
    if (num(bill.amount) / dollarRate <= largeBillUsd(bill.region_id)) continue;
    const dueDayKey = billDueDayKey(bill.month_key, dayKeyInZone(new Date(bill.created_at)));
    if (todayKey <= dueDayKey) continue;

    const remaining = num(bill.remaining_amount);
    const customer = joined(bill.customers);
    const entry = lateByCustomer.get(bill.customer_id) ?? {
      customerNumber: customer?.customer_number ?? "",
      customerName: customer?.full_name ?? "Unknown customer",
      regionName: regionName(bill.region_id),
      remaining: 0,
      remainingUsd: 0,
      billCount: 0,
      oldestMonthKey: bill.month_key,
      firstDueDayKey: dueDayKey
    };
    entry.remaining += remaining;
    entry.remainingUsd += remaining / dollarRate;
    entry.billCount += 1;
    if (bill.month_key < entry.oldestMonthKey) entry.oldestMonthKey = bill.month_key;
    if (dueDayKey < entry.firstDueDayKey) entry.firstDueDayKey = dueDayKey;
    lateByCustomer.set(bill.customer_id, entry);
  }
  const lateCustomers: TodayLateBillCustomer[] = Array.from(lateByCustomer.values())
    .sort((a, b) => b.remaining - a.remaining || a.customerName.localeCompare(b.customerName))
    .map(({ firstDueDayKey, ...entry }) => ({
      ...entry,
      remaining: money(entry.remaining),
      remainingUsd: money(entry.remainingUsd),
      daysLate: daysBetween(firstDueDayKey, todayKey)
    }));

  // ---- what needs attention ------------------------------------------------
  const warnings: TodayAlert[] = [];
  const notes: TodayAlert[] = [];
  const byMonthThenRegion = (a: BatchRow, b: BatchRow) =>
    a.month_key.localeCompare(b.month_key) || regionName(a.region_id).localeCompare(regionName(b.region_id));

  if (lateCustomers.length > 0) {
    const named = lateCustomers.slice(0, 2).map((customer) => customer.customerName);
    const others = lateCustomers.length - named.length;
    warnings.push({
      level: "warning",
      kind: "large-bills",
      title: `${formatNumber(lateCustomers.length)} ${lateCustomers.length === 1 ? "customer has" : "customers have"} ${aLargeBill(largeBillThresholds)} still unpaid`,
      detail: `${named.join(", ")}${others > 0 ? ` and ${others} more` : ""}.`
    });
  }

  for (const batch of openBatches.filter((b) => b.status === "pending_review").sort(byMonthThenRegion)) {
    const waited = batch.submitted_at ? daysBetween(dayKeyInZone(new Date(batch.submitted_at)), todayKey) : 0;
    (waited >= APPROVAL_WAIT_WARNING_DAYS ? warnings : notes).push({
      level: waited >= APPROVAL_WAIT_WARNING_DAYS ? "warning" : "info",
      kind: "approval-waiting",
      title: `${regionName(batch.region_id)}: ${monthName(batch.month_key, todayKey)} readings are waiting for approval`,
      detail: batch.submitted_at ? `Sent ${daysAgo(waited)}.` : undefined
    });
  }
  for (const monthKey of waitingApprovalMonths.sort()) {
    if (pricedMonths.has(monthKey)) continue;
    warnings.push({
      level: "warning",
      kind: "price-missing",
      title: `The kWh price for ${monthName(monthKey, todayKey)} is not set`,
      detail: "Bills cannot be posted until it is entered."
    });
  }
  for (const batch of openBatches.filter((b) => b.status === "changes_requested").sort(byMonthThenRegion)) {
    notes.push({
      level: "info",
      kind: "sent-back",
      title: `${regionName(batch.region_id)}: ${monthName(batch.month_key, todayKey)} readings were sent back for correction`,
      detail: `Sent back ${daysAgo(daysBetween(dayKeyInZone(new Date(batch.updated_at)), todayKey))}.`
    });
  }

  // Readings for a month can be entered until the 26th of the month after it.
  const entryLastDayKey = `${addMonths(entryMonthKey, 1)}-${String(ENTRY_UNLOCK_DAY - 1).padStart(2, "0")}`;
  const entryDaysLeft = daysBetween(todayKey, entryLastDayKey);
  if (entryDaysLeft >= 0 && entryDaysLeft <= ENTRY_CLOSING_ALERT_DAYS) {
    const regionsWithCustomers = new Set(billableCustomers.map((customer) => customer.region_id));
    const sentRegions = new Set(
      entryBatches.filter((batch) => batch.status !== "draft").map((batch) => batch.region_id)
    );
    for (const region of shownRegions) {
      if (!regionsWithCustomers.has(region.id) || sentRegions.has(region.id)) continue;
      (entryDaysLeft <= 2 ? warnings : notes).push({
        level: entryDaysLeft <= 2 ? "warning" : "info",
        kind: "readings-not-sent",
        title: `${region.name}: ${monthName(entryMonthKey, todayKey)} readings are not sent yet`,
        detail:
          entryDaysLeft === 0
            ? "Entry closes today."
            : `Entry closes in ${entryDaysLeft} ${entryDaysLeft === 1 ? "day" : "days"} (${shortDay(entryLastDayKey)}).`
      });
    }
  }

  if (oldestWaitingDayKey && daysBetween(oldestWaitingDayKey, todayKey) >= COLLECTION_WAIT_ALERT_DAYS) {
    warnings.push({
      level: "warning",
      kind: "collector-waiting",
      title: `Collector money has been waiting for confirmation since ${shortDay(oldestWaitingDayKey)}`,
      detail: `${waitingLogs.length} ${waitingLogs.length === 1 ? "collection is" : "collections are"} not confirmed yet.`
    });
  }
  if (correctedCount > 0) {
    notes.push({
      level: "info",
      kind: "collector-corrected",
      title: `${correctedCount} collector ${correctedCount === 1 ? "amount was" : "amounts were"} corrected in the last 7 days`,
      detail: "The employee changed what the collector had entered."
    });
  }

  return {
    generatedAt: now.toISOString(),
    todayKey,
    dollarRate,
    region: onlyRegion?.code ?? "all",
    regions: regions.map((region) => ({ code: region.code, name: region.name })),
    cash: {
      todayTotal: money(totalByDay.get(todayKey) ?? 0),
      todayCount,
      yesterdayTotal: money(totalByDay.get(yesterdayKey) ?? 0),
      byRegion: shownRegions.map((region) => ({
        code: region.code,
        name: region.name,
        total: money(todayByRegion.get(region.id) ?? 0)
      })),
      lastSevenDays,
      waitingWithCollector: {
        count: waitingLogs.length,
        lbp: money(waitingLbp),
        usd: money(waitingUsd),
        oldestDayKey: oldestWaitingDayKey
      }
    },
    bills: monthFigures.bills,
    lateLargeBills: {
      thresholds: largeBillThresholds,
      dueDay: LATE_BILL_DUE_DAY,
      customers: lateCustomers,
      remaining: money(lateCustomers.reduce((sum, customer) => sum + customer.remaining, 0)),
      remainingUsd: money(lateCustomers.reduce((sum, customer) => sum + customer.remainingUsd, 0))
    },
    energy: monthFigures.energy,
    alerts: [...warnings, ...notes]
  };
}
