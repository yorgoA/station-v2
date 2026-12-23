import type { SupabaseClient } from "@supabase/supabase-js";
import { readMonthFigures } from "../today/month-figures";
import { num, unwrap, type Amount, type RegionRow } from "../today/rows";
import { addDays, startOfDayInZone } from "../today/station-day";
import { buildTodaySummary, entryMonthFor, monthName } from "../today/summary";
import type { ManagerAlert, ManagerCorrectedCollection, ManagerMonthSummary } from "../types/manager-month";

/**
 * The manager home: one month at a glance. Read-only. The month's money and
 * energy come from readMonthFigures() and the alerts from buildTodaySummary(),
 * the same code /today uses, so both pages show the same numbers. What is
 * added here is only what the manager, and nobody else, can act on.
 */

const MONTH_KEY_PATTERN = /^[0-9]{4}-(0[1-9]|1[0-2])$/;

type TariffRow = { kwh_price: Amount; usd_rate: Amount };
type GeneratorRow = { region_id: string; generator_kwh: Amount; entered_at: string | null };
type CorrectedRow = {
  id: string;
  customer_name: string | null;
  customer_number: string | null;
  month_key: string | null;
  collected_amount: Amount;
  currency: string | null;
  modification_reason: string | null;
  validated_by_employee_at: string | null;
};

function list(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export async function buildManagerMonth(
  supabase: SupabaseClient,
  options: { monthKey?: string | null; regionCode?: string | null },
  now: Date = new Date()
): Promise<ManagerMonthSummary> {
  const [today, regionsResult] = await Promise.all([
    buildTodaySummary(supabase, now),
    supabase.from("regions").select("id, code, name").eq("is_active", true).order("name")
  ]);
  const regions = unwrap<RegionRow>("regions", regionsResult);
  const onlyRegion = regions.find((region) => region.code === options.regionCode) ?? null;
  const shownRegions = onlyRegion ? [onlyRegion] : regions;

  // Without a month in the address the page opens on the month /today shows.
  const monthKey =
    options.monthKey && MONTH_KEY_PATTERN.test(options.monthKey)
      ? options.monthKey
      : (today.bills.monthKey ?? entryMonthFor(today.todayKey));
  // The same 7 days as the "collector amounts corrected" count of /today.
  const weekStartIso = startOfDayInZone(addDays(today.todayKey, -6)).toISOString();

  const [figures, tariffResult, generatorResult, correctedResult] = await Promise.all([
    // Already read for /today when it is that month, for every region.
    monthKey === today.bills.monthKey && !onlyRegion
      ? Promise.resolve({ bills: today.bills, energy: today.energy })
      : readMonthFigures(supabase, monthKey, regions, onlyRegion?.id),
    supabase.from("monthly_kwh_tariffs").select("kwh_price, usd_rate").eq("month_key", monthKey),
    supabase
      .from("generator_monthly_readings")
      .select("region_id, generator_kwh, entered_at")
      .eq("month_key", monthKey),
    supabase
      .from("qr_collection_logs")
      .select(
        "id, customer_name, customer_number, month_key, collected_amount, currency, modification_reason, validated_by_employee_at"
      )
      .eq("modified_by_employee", true)
      .gte("validated_by_employee_at", weekStartIso)
      .order("validated_by_employee_at", { ascending: false })
      .limit(50)
  ]);
  const tariff = unwrap<TariffRow>("the month's prices", tariffResult)[0] ?? null;
  const generatorRows = unwrap<GeneratorRow>("generator readings", generatorResult);
  const correctedRows = unwrap<CorrectedRow>("corrected collections", correctedResult);

  const kwhPrice = tariff && num(tariff.kwh_price) > 0 ? num(tariff.kwh_price) : null;
  const usdRate = tariff && num(tariff.usd_rate) > 0 ? num(tariff.usd_rate) : null;
  const generatorByRegion = new Map(generatorRows.map((row) => [row.region_id, row]));
  const month = monthName(monthKey, today.todayKey);
  const { bills, energy } = figures;

  // ---- what only the manager can act on -------------------------------------
  const warnings: ManagerAlert[] = [];
  const notes: ManagerAlert[] = [];

  if (energy.generatorMissingFor.length > 0) {
    warnings.push({
      level: "warning",
      kind: "generator-missing",
      title: `The generator kWh for ${month} is not entered`,
      detail: `Missing for ${list(energy.generatorMissingFor)}. The loss shows once it is saved.`
    });
  }

  const priceTitle = `The kWh price for ${month} is not set`;
  if (kwhPrice === null) {
    // /today already raises this one when readings are waiting for approval.
    // A month with bills was priced when it was posted or loaded.
    if (bills.billCount === 0 && !today.alerts.some((alert) => alert.title === priceTitle)) {
      notes.push({
        level: "info",
        kind: "price-missing",
        title: priceTitle,
        detail: "Bills cannot be posted until it is entered, with the dollar rate."
      });
    }
  } else if (usdRate === null && !(bills.billCount > 0 && bills.remaining <= 0)) {
    // Nothing is left to print or collect on a month that is fully paid.
    (bills.remaining > 0 ? warnings : notes).push({
      level: bills.remaining > 0 ? "warning" : "info",
      kind: "rate-missing",
      title: `The dollar rate printed on the ${month} bills is not set`,
      detail: "Bills print in LBP only, and dollars brought by a collector cannot be confirmed."
    });
  }

  const todayWarnings = today.alerts.filter((alert) => alert.level === "warning");
  const todayNotes = today.alerts.filter((alert) => alert.level !== "warning");

  const correctedCollections: ManagerCorrectedCollection[] = correctedRows.map((row) => ({
    id: row.id,
    customerName: row.customer_name ?? "",
    customerNumber: row.customer_number ?? "",
    monthKey: row.month_key ?? "",
    collectedAmount: num(row.collected_amount),
    currency: (row.currency ?? "LBP").toUpperCase(),
    reason: row.modification_reason ?? "",
    correctedAt: row.validated_by_employee_at
  }));

  return {
    generatedAt: today.generatedAt,
    todayKey: today.todayKey,
    monthKey,
    latestBillMonthKey: today.bills.monthKey,
    region: onlyRegion?.code ?? "all",
    regions: regions.map((region) => ({ code: region.code, name: region.name })),
    bills,
    energy,
    generator: shownRegions.map((region) => {
      const reading = generatorByRegion.get(region.id);
      return {
        code: region.code,
        name: region.name,
        generatorKwh: reading ? num(reading.generator_kwh) : null,
        enteredAt: reading?.entered_at ?? null
      };
    }),
    dollarRate: today.dollarRate,
    prices: { kwhPrice, usdRate },
    alerts: [...todayWarnings, ...warnings, ...todayNotes, ...notes],
    lateLargeBills: today.lateLargeBills,
    correctedCollections
  };
}
