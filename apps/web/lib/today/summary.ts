import type { SupabaseClient } from "@supabase/supabase-js";
import { ENTRY_UNLOCK_DAY } from "../constants/months";
import type { TodayAlert, TodayBillsRegion, TodaySummary } from "../types/today";
import { addDays, addMonths, dayKeyInZone, daysBetween, startOfDayInZone } from "./station-day";

/**
 * Everything the /today page shows, read in one pass. Read-only: nothing here
 * writes, and no amount is recalculated -- money comes from the bills and
 * payments exactly as they were posted.
 */

const PAGE_SIZE = 1000;

type QueryPage<Row> = { data: Row[] | null; error: { message: string } | null };

/**
 * Supabase returns at most 1,000 rows per request, without saying so. This
 * reads every page; `page` must build a fresh query each time, ordered by a
 * unique column so no row is skipped or repeated between pages.
 */
async function readAll<Row>(
  what: string,
  page: (from: number, to: number) => PromiseLike<QueryPage<Row>>
): Promise<Row[]> {
  const rows: Row[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Today summary: reading ${what} failed: ${error.message}`);
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < PAGE_SIZE) return rows;
  }
}

function unwrap<Row>(what: string, result: QueryPage<Row>): Row[] {
  if (result.error) throw new Error(`Today summary: reading ${what} failed: ${result.error.message}`);
  return result.data ?? [];
}

/** A joined row arrives as an object, or as a one-item list, depending on the relation. */
type Joined<T> = T | T[] | null;

function joined<T>(node: Joined<T>): T | null {
  return Array.isArray(node) ? (node[0] ?? null) : node;
}

type Amount = number | string | null;

type RegionRow = { id: string; code: string; name: string };
type PaymentRow = { amount: Amount; created_at: string; customers: Joined<{ region_id: string }> };
type WaitingLogRow = { collected_amount: Amount; currency: string | null; scanned_at: string };
type BatchRow = {
  month_key: string;
  region_id: string;
  status: string;
  submitted_at: string | null;
  updated_at: string;
};
type BillRow = {
  amount: Amount;
  paid_amount: Amount;
  remaining_amount: Amount;
  consumption_kwh: Amount;
  region_id: string;
  customers: Joined<{ is_free_customer: boolean | null }>;
};
type UnpaidBillRow = { customer_id: string; remaining_amount: Amount };
type GeneratorRow = { region_id: string; generator_kwh: Amount };

function num(value: Amount): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** Sums of 2-decimal amounts pick up float dust (0.1 + 0.2); trim it once, at the end. */
function money(value: number): number {
  return Math.round(value * 100) / 100;
}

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
function monthName(monthKey: string, todayKey: string): string {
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
function entryMonthFor(todayKey: string): string {
  const monthKey = todayKey.slice(0, 7);
  return Number(todayKey.slice(8, 10)) >= ENTRY_UNLOCK_DAY ? monthKey : addMonths(monthKey, -1);
}

/** Days a collection can wait for the employee before it is raised as an alert. */
const COLLECTION_WAIT_ALERT_DAYS = 3;
/** Days a batch can wait for approval before the alert turns into a warning. */
const APPROVAL_WAIT_WARNING_DAYS = 3;
/** "Readings not sent yet" is only raised this close to the end of the entry window. */
const ENTRY_CLOSING_ALERT_DAYS = 7;

export async function buildTodaySummary(
  supabase: SupabaseClient,
  now: Date = new Date()
): Promise<TodaySummary> {
  const todayKey = dayKeyInZone(now);
  const yesterdayKey = addDays(todayKey, -1);
  const weekStartKey = addDays(todayKey, -6);
  const weekStartIso = startOfDayInZone(weekStartKey).toISOString();
  const tomorrowStartIso = startOfDayInZone(addDays(todayKey, 1)).toISOString();
  const entryMonthKey = entryMonthFor(todayKey);

  const [
    regionsResult,
    payments,
    waitingLogs,
    latestBillResult,
    openBatchesResult,
    entryBatchesResult,
    billableCustomers,
    correctedResult
  ] = await Promise.all([
    supabase.from("regions").select("id, code, name").eq("is_active", true).order("name"),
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
        .select("id, collected_amount, currency, scanned_at")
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
    supabase
      .from("qr_collection_logs")
      .select("id", { count: "exact", head: true })
      .eq("modified_by_employee", true)
      .gte("validated_by_employee_at", weekStartIso)
  ]);

  const regions = unwrap<RegionRow>("regions", regionsResult);
  const regionById = new Map(regions.map((region) => [region.id, region]));
  const regionName = (id: string) => regionById.get(id)?.name ?? "Unknown region";
  const billMonthKey =
    unwrap<{ month_key: string }>("latest bill month", latestBillResult)[0]?.month_key ?? null;
  const openBatches = unwrap<BatchRow>("open batches", openBatchesResult);
  const entryBatches = unwrap<{ region_id: string; status: string }>(
    "entry month batches",
    entryBatchesResult
  );
  if (correctedResult.error) {
    throw new Error(`Today summary: reading corrected collections failed: ${correctedResult.error.message}`);
  }
  const correctedCount = correctedResult.count ?? 0;

  const waitingApprovalMonths = Array.from(
    new Set(openBatches.filter((batch) => batch.status === "pending_review").map((batch) => batch.month_key))
  );

  const [monthBills, olderUnpaidBills, generatorResult, tariffResult] = await Promise.all([
    billMonthKey
      ? readAll<BillRow>("bills", (from, to) =>
          supabase
            .from("bills")
            .select(
              "id, amount, paid_amount, remaining_amount, consumption_kwh, region_id, customers!inner(is_free_customer)"
            )
            .eq("month_key", billMonthKey)
            .order("id")
            .range(from, to)
        )
      : Promise.resolve([] as BillRow[]),
    billMonthKey
      ? readAll<UnpaidBillRow>("older unpaid bills", (from, to) =>
          supabase
            .from("bills")
            .select("id, customer_id, remaining_amount")
            .lt("month_key", billMonthKey)
            .gt("remaining_amount", 0)
            .order("id")
            .range(from, to)
        )
      : Promise.resolve([] as UnpaidBillRow[]),
    billMonthKey
      ? supabase
          .from("generator_monthly_readings")
          .select("region_id, generator_kwh")
          .eq("month_key", billMonthKey)
      : Promise.resolve({ data: [], error: null }),
    waitingApprovalMonths.length > 0
      ? supabase.from("monthly_kwh_tariffs").select("month_key").in("month_key", waitingApprovalMonths)
      : Promise.resolve({ data: [], error: null })
  ]);
  const generatorRows = unwrap<GeneratorRow>("generator readings", generatorResult);
  const pricedMonths = new Set(
    unwrap<{ month_key: string }>("kWh prices", tariffResult).map((row) => row.month_key)
  );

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

  // ---- bills of the newest posted month -----------------------------------
  const emptyRegionBills = (): Omit<TodayBillsRegion, "code" | "name"> => ({
    billed: 0,
    collected: 0,
    remaining: 0,
    billCount: 0,
    paidCount: 0
  });
  const billsByRegion = new Map(regions.map((region) => [region.id, emptyRegionBills()]));
  const kwhByRegion = new Map<string, { paying: number; free: number }>();
  for (const bill of monthBills) {
    const amount = num(bill.amount);
    const remaining = num(bill.remaining_amount);
    const totals = billsByRegion.get(bill.region_id) ?? emptyRegionBills();
    totals.billed += amount;
    totals.collected += num(bill.paid_amount);
    totals.remaining += remaining;
    if (amount > 0) {
      totals.billCount += 1;
      if (remaining <= 0) totals.paidCount += 1;
    }
    billsByRegion.set(bill.region_id, totals);

    const kwh = kwhByRegion.get(bill.region_id) ?? { paying: 0, free: 0 };
    if (joined(bill.customers)?.is_free_customer) kwh.free += num(bill.consumption_kwh);
    else kwh.paying += num(bill.consumption_kwh);
    kwhByRegion.set(bill.region_id, kwh);
  }
  const billRegions: TodayBillsRegion[] = Array.from(billsByRegion, ([regionId, totals]) => ({
    code: regionById.get(regionId)?.code ?? "",
    name: regionName(regionId),
    billed: money(totals.billed),
    collected: money(totals.collected),
    remaining: money(totals.remaining),
    billCount: totals.billCount,
    paidCount: totals.paidCount
  }));
  const sumRegions = (pick: (region: TodayBillsRegion) => number) =>
    billRegions.reduce((sum, region) => sum + pick(region), 0);

  // ---- energy of the same month -------------------------------------------
  const generatorByRegion = new Map(generatorRows.map((row) => [row.region_id, num(row.generator_kwh)]));
  const regionsWithKwh = Array.from(kwhByRegion.keys());
  const generatorMissingFor = regionsWithKwh.filter((id) => !generatorByRegion.has(id)).map(regionName);
  const payingKwh = regionsWithKwh.reduce((sum, id) => sum + (kwhByRegion.get(id)?.paying ?? 0), 0);
  const freeKwh = regionsWithKwh.reduce((sum, id) => sum + (kwhByRegion.get(id)?.free ?? 0), 0);
  const generatorKwh =
    regionsWithKwh.length > 0 && generatorMissingFor.length === 0
      ? regionsWithKwh.reduce((sum, id) => sum + (generatorByRegion.get(id) ?? 0), 0)
      : null;
  // README: loss % = (generator kWh - kWh billed to paying customers) / generator kWh.
  const lossPercent =
    generatorKwh !== null && generatorKwh > 0
      ? Math.round(((generatorKwh - payingKwh) / generatorKwh) * 1000) / 10
      : null;

  // ---- what needs attention ------------------------------------------------
  const warnings: TodayAlert[] = [];
  const notes: TodayAlert[] = [];
  const byMonthThenRegion = (a: BatchRow, b: BatchRow) =>
    a.month_key.localeCompare(b.month_key) || regionName(a.region_id).localeCompare(regionName(b.region_id));

  for (const batch of openBatches.filter((b) => b.status === "pending_review").sort(byMonthThenRegion)) {
    const waited = batch.submitted_at ? daysBetween(dayKeyInZone(new Date(batch.submitted_at)), todayKey) : 0;
    (waited >= APPROVAL_WAIT_WARNING_DAYS ? warnings : notes).push({
      level: waited >= APPROVAL_WAIT_WARNING_DAYS ? "warning" : "info",
      title: `${regionName(batch.region_id)}: ${monthName(batch.month_key, todayKey)} readings are waiting for approval`,
      detail: batch.submitted_at ? `Sent ${daysAgo(waited)}.` : undefined
    });
  }
  for (const monthKey of waitingApprovalMonths.sort()) {
    if (pricedMonths.has(monthKey)) continue;
    warnings.push({
      level: "warning",
      title: `The kWh price for ${monthName(monthKey, todayKey)} is not set`,
      detail: "Bills cannot be posted until it is entered."
    });
  }
  for (const batch of openBatches.filter((b) => b.status === "changes_requested").sort(byMonthThenRegion)) {
    notes.push({
      level: "info",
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
    for (const region of regions) {
      if (!regionsWithCustomers.has(region.id) || sentRegions.has(region.id)) continue;
      (entryDaysLeft <= 2 ? warnings : notes).push({
        level: entryDaysLeft <= 2 ? "warning" : "info",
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
      title: `Collector money has been waiting for confirmation since ${shortDay(oldestWaitingDayKey)}`,
      detail: `${waitingLogs.length} ${waitingLogs.length === 1 ? "collection is" : "collections are"} not confirmed yet.`
    });
  }
  if (correctedCount > 0) {
    notes.push({
      level: "info",
      title: `${correctedCount} collector ${correctedCount === 1 ? "amount was" : "amounts were"} corrected in the last 7 days`,
      detail: "The employee changed what the collector had entered."
    });
  }

  return {
    generatedAt: now.toISOString(),
    todayKey,
    cash: {
      todayTotal: money(totalByDay.get(todayKey) ?? 0),
      todayCount,
      yesterdayTotal: money(totalByDay.get(yesterdayKey) ?? 0),
      byRegion: regions.map((region) => ({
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
    bills: {
      monthKey: billMonthKey,
      billed: money(sumRegions((region) => region.billed)),
      collected: money(sumRegions((region) => region.collected)),
      remaining: money(sumRegions((region) => region.remaining)),
      billCount: sumRegions((region) => region.billCount),
      paidCount: sumRegions((region) => region.paidCount),
      byRegion: billRegions,
      olderUnpaid: {
        amount: money(olderUnpaidBills.reduce((sum, bill) => sum + num(bill.remaining_amount), 0)),
        customerCount: new Set(olderUnpaidBills.map((bill) => bill.customer_id)).size
      }
    },
    energy: {
      monthKey: billMonthKey,
      payingKwh: Math.round(payingKwh * 10) / 10,
      freeKwh: Math.round(freeKwh * 10) / 10,
      generatorKwh: generatorKwh === null ? null : Math.round(generatorKwh * 10) / 10,
      lossPercent,
      generatorMissingFor
    },
    alerts: [...warnings, ...notes]
  };
}
