import type { SupabaseClient } from "@supabase/supabase-js";
import { readDollarRate } from "./settings/dollar-rate-store";
import { readMonthFigures } from "./today/month-figures";
import { num, unwrap, type Amount, type RegionRow } from "./today/rows";

/**
 * One billing month for the portal's KPI page: what each region billed and collected, and the
 * kWh behind it. Read-only. The figures are those of /today and of the manager home
 * (readMonthFigures), so the portal cannot show another number than the app.
 */

export const MONTH_KEY_PATTERN = /^[0-9]{4}-(0[1-9]|1[0-2])$/;

export type PortalKpisRegion = {
  code: string;
  name: string;
  /** LBP, from the bills exactly as posted */
  billed: number;
  collected: number;
  remaining: number;
  /** Bills with an amount to pay, and how many of them are fully paid */
  billCount: number;
  paidCount: number;
  /** kWh on the bills of paying customers, and kWh given to free customers */
  payingKwh: number;
  freeKwh: number;
  /** The generator's kWh typed for the month, or null until it is saved */
  generatorKwh: number | null;
};

export type PortalKpis = {
  month: string;
  /** False until the bills of that month are posted: every figure is then zero */
  posted: boolean;
  /** LBP for one kWh that month, or null until the price is typed */
  kwhPrice: number | null;
  /** LBP for one dollar: the month's own rate when it has one, else the rate of the screens */
  dollarRate: number;
  dollarRateOf: "month" | "screens";
  regions: PortalKpisRegion[];
};

type TariffRow = { kwh_price: Amount; usd_rate: Amount };

export async function readPortalKpis(supabase: SupabaseClient, month: string): Promise<PortalKpis> {
  const [regionsResult, tariffResult, screens] = await Promise.all([
    supabase.from("regions").select("id, code, name").eq("is_active", true).order("name"),
    supabase.from("monthly_kwh_tariffs").select("kwh_price, usd_rate").eq("month_key", month),
    readDollarRate(supabase)
  ]);
  const regions = unwrap<RegionRow>("regions", regionsResult);
  const tariff = unwrap<TariffRow>("the kWh price", tariffResult)[0] ?? null;
  const { bills, energy } = await readMonthFigures(supabase, month, regions);

  const energyOf = new Map(energy.byRegion.map((region) => [region.code, region]));
  const monthRate = tariff ? num(tariff.usd_rate) : 0;

  return {
    month,
    posted: bills.billCount > 0 || energy.payingKwh > 0 || energy.freeKwh > 0,
    kwhPrice: tariff ? num(tariff.kwh_price) : null,
    dollarRate: monthRate > 0 ? monthRate : screens.rate,
    dollarRateOf: monthRate > 0 ? "month" : "screens",
    regions: bills.byRegion.map((region) => {
      const kwh = energyOf.get(region.code);
      return {
        code: region.code,
        name: region.name,
        billed: region.billed,
        collected: region.collected,
        remaining: region.remaining,
        billCount: region.billCount,
        paidCount: region.paidCount,
        payingKwh: kwh?.payingKwh ?? 0,
        freeKwh: kwh?.freeKwh ?? 0,
        generatorKwh: kwh?.generatorKwh ?? null
      };
    })
  };
}
