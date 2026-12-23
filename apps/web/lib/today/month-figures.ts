import type { SupabaseClient } from "@supabase/supabase-js";
import type { TodayBills, TodayBillsRegion, TodayEnergy, TodayEnergyRegion } from "../types/today";
import { joined, money, num, readAll, unwrap, type Amount, type Joined, type RegionRow } from "./rows";

/**
 * The money and energy figures of one billing month. /today and the manager
 * home both read them here, so the two pages cannot disagree. Read-only, and
 * no amount is recalculated: money comes from the bills exactly as posted.
 */

type BillRow = {
  amount: Amount;
  paid_amount: Amount;
  remaining_amount: Amount;
  consumption_kwh: Amount;
  region_id: string;
  customers: Joined<{ is_free_customer: boolean | null; customer_number: string | null }>;
};
type UnpaidBillRow = { customer_id: string; remaining_amount: Amount };
type GeneratorRow = { region_id: string; generator_kwh: Amount };

export type MonthFigures = {
  bills: TodayBills;
  energy: TodayEnergy;
};

/**
 * @param monthKey      the billing month, or null before the first posting
 * @param regions       the regions listed in the per-region lines
 * @param onlyRegionId  when set, every figure is limited to that one region
 */
export async function readMonthFigures(
  supabase: SupabaseClient,
  monthKey: string | null,
  regions: RegionRow[],
  onlyRegionId?: string
): Promise<MonthFigures> {
  const regionById = new Map(regions.map((region) => [region.id, region]));
  const regionName = (id: string) => regionById.get(id)?.name ?? "Unknown region";
  const listedRegions = onlyRegionId ? regions.filter((region) => region.id === onlyRegionId) : regions;

  const [monthBills, olderUnpaidBills, generatorResult] = await Promise.all([
    monthKey
      ? readAll<BillRow>("bills", (from, to) => {
          const query = supabase
            .from("bills")
            .select(
              "id, amount, paid_amount, remaining_amount, consumption_kwh, region_id, customers!inner(is_free_customer, customer_number)"
            )
            .eq("month_key", monthKey);
          return (onlyRegionId ? query.eq("region_id", onlyRegionId) : query).order("id").range(from, to);
        })
      : Promise.resolve([] as BillRow[]),
    monthKey
      ? readAll<UnpaidBillRow>("older unpaid bills", (from, to) => {
          const query = supabase
            .from("bills")
            .select("id, customer_id, remaining_amount")
            .lt("month_key", monthKey)
            .gt("remaining_amount", 0);
          return (onlyRegionId ? query.eq("region_id", onlyRegionId) : query).order("id").range(from, to);
        })
      : Promise.resolve([] as UnpaidBillRow[]),
    monthKey
      ? (() => {
          const query = supabase
            .from("generator_monthly_readings")
            .select("region_id, generator_kwh")
            .eq("month_key", monthKey);
          return onlyRegionId ? query.eq("region_id", onlyRegionId) : query;
        })()
      : Promise.resolve({ data: [], error: null })
  ]);
  const generatorRows = unwrap<GeneratorRow>("generator readings", generatorResult);

  // ---- bills of the month --------------------------------------------------
  const emptyRegionBills = (): Omit<TodayBillsRegion, "code" | "name"> => ({
    billed: 0,
    collected: 0,
    remaining: 0,
    billCount: 0,
    paidCount: 0
  });
  const billsByRegion = new Map(listedRegions.map((region) => [region.id, emptyRegionBills()]));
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
    const customer = joined(bill.customers);
    if (!customer?.is_free_customer) kwh.paying += num(bill.consumption_kwh);
    // A monitor meter ("M-") is never charged, but it is not a free customer:
    // it measures a line whose energy is already on its customers' own meters,
    // so it is left out of every total here.
    else if (!String(customer.customer_number ?? "").startsWith("M-")) kwh.free += num(bill.consumption_kwh);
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

  // ---- energy of the same month --------------------------------------------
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
  const lossOf = (generator: number | null, paying: number) =>
    generator !== null && generator > 0 ? Math.round(((generator - paying) / generator) * 1000) / 10 : null;
  const lossPercent = lossOf(generatorKwh, payingKwh);
  const oneDecimal = (value: number) => Math.round(value * 10) / 10;
  const energyRegions: TodayEnergyRegion[] = listedRegions.map((region) => {
    const kwh = kwhByRegion.get(region.id) ?? { paying: 0, free: 0 };
    const generator = generatorByRegion.get(region.id) ?? null;
    return {
      code: region.code,
      name: region.name,
      payingKwh: oneDecimal(kwh.paying),
      freeKwh: oneDecimal(kwh.free),
      generatorKwh: generator === null ? null : oneDecimal(generator),
      lossPercent: lossOf(generator, kwh.paying)
    };
  });

  return {
    bills: {
      monthKey,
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
      monthKey,
      payingKwh: Math.round(payingKwh * 10) / 10,
      freeKwh: Math.round(freeKwh * 10) / 10,
      generatorKwh: generatorKwh === null ? null : Math.round(generatorKwh * 10) / 10,
      lossPercent,
      generatorMissingFor,
      byRegion: energyRegions
    }
  };
}
