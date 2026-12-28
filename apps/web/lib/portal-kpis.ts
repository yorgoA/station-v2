import type { SupabaseClient } from "@supabase/supabase-js";
import { readDollarRate } from "./settings/dollar-rate-store";
import { readMonthFigures } from "./today/month-figures";
import {
  joined,
  money,
  num,
  readActiveRegions,
  readAll,
  unwrap,
  type Amount,
  type Joined
} from "./today/rows";

/**
 * One billing month for the portal's KPI page and month-end report: what each region billed and
 * collected, the kWh behind it, and the customers worth naming (the largest bills, and the bills
 * not paid yet). Read-only. The totals are those of /today and of the manager home
 * (readMonthFigures), so the portal cannot show another number than the app; a customer's
 * amounts are those of the bill exactly as posted.
 */

export const MONTH_KEY_PATTERN = /^[0-9]{4}-(0[1-9]|1[0-2])$/;

/** How many customers a list names. The count beside a list says how many there are in all. */
const NAMED = 10;

/** One customer's bill of the month, in LBP. */
export type PortalKpisCustomer = {
  number: string;
  name: string;
  billed: number;
  /** What is left to pay on that bill */
  remaining: number;
};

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
  /** Bills of the month with something left to pay: how many, and the largest amounts first */
  unpaidCount: number;
  unpaid: PortalKpisCustomer[];
  /** The largest bills of the month */
  biggest: PortalKpisCustomer[];
  /** Bills of earlier months not fully paid yet: what is left on them, and for how many customers */
  olderUnpaid: { amount: number; customerCount: number };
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
type CustomerBillRow = {
  amount: Amount;
  remaining_amount: Amount;
  region_id: string;
  customers: Joined<{ customer_number: string | null; full_name: string | null }>;
};
type OlderBillRow = { customer_id: string; region_id: string; remaining_amount: Amount };

type RegionCustomers = Pick<PortalKpisRegion, "unpaidCount" | "unpaid" | "biggest" | "olderUnpaid">;

const NO_CUSTOMERS: RegionCustomers = {
  unpaidCount: 0,
  unpaid: [],
  biggest: [],
  olderUnpaid: { amount: 0, customerCount: 0 }
};

/** The customers to name in each region, by region id. */
async function readCustomers(supabase: SupabaseClient, month: string): Promise<Map<string, RegionCustomers>> {
  const [monthBills, olderBills] = await Promise.all([
    readAll<CustomerBillRow>("the bills of the month", (from, to) =>
      supabase
        .from("bills")
        .select("id, amount, remaining_amount, region_id, customers!inner(customer_number, full_name)")
        .eq("month_key", month)
        .gt("amount", 0)
        .order("id")
        .range(from, to)
    ),
    readAll<OlderBillRow>("older unpaid bills", (from, to) =>
      supabase
        .from("bills")
        .select("id, customer_id, region_id, remaining_amount")
        .lt("month_key", month)
        .gt("remaining_amount", 0)
        .order("id")
        .range(from, to)
    )
  ]);

  const bills = new Map<string, PortalKpisCustomer[]>();
  for (const bill of monthBills) {
    const customer = joined(bill.customers);
    const line: PortalKpisCustomer = {
      number: customer?.customer_number ?? "",
      name: customer?.full_name ?? "",
      billed: num(bill.amount),
      remaining: num(bill.remaining_amount)
    };
    bills.set(bill.region_id, [...(bills.get(bill.region_id) ?? []), line]);
  }
  const older = new Map<string, { amount: number; customers: Set<string> }>();
  for (const bill of olderBills) {
    const sum = older.get(bill.region_id) ?? { amount: 0, customers: new Set<string>() };
    sum.amount += num(bill.remaining_amount);
    sum.customers.add(bill.customer_id);
    older.set(bill.region_id, sum);
  }

  const byRegion = new Map<string, RegionCustomers>();
  for (const regionId of new Set([...bills.keys(), ...older.keys()])) {
    const lines = bills.get(regionId) ?? [];
    const unpaid = lines.filter((line) => line.remaining > 0).sort((a, b) => b.remaining - a.remaining);
    const late = older.get(regionId);
    byRegion.set(regionId, {
      unpaidCount: unpaid.length,
      unpaid: unpaid.slice(0, NAMED),
      biggest: [...lines].sort((a, b) => b.billed - a.billed).slice(0, NAMED),
      olderUnpaid: { amount: money(late?.amount ?? 0), customerCount: late?.customers.size ?? 0 }
    });
  }
  return byRegion;
}

export async function readPortalKpis(supabase: SupabaseClient, month: string): Promise<PortalKpis> {
  const [regions, tariffResult, screens] = await Promise.all([
    readActiveRegions(supabase),
    supabase.from("monthly_kwh_tariffs").select("kwh_price, usd_rate").eq("month_key", month),
    readDollarRate(supabase)
  ]);
  const tariff = unwrap<TariffRow>("the kWh price", tariffResult)[0] ?? null;
  const [{ bills, energy }, customers] = await Promise.all([
    readMonthFigures(supabase, month, regions),
    readCustomers(supabase, month)
  ]);

  const energyOf = new Map(energy.byRegion.map((region) => [region.code, region]));
  const customersOf = new Map(regions.map((region) => [region.code, customers.get(region.id)]));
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
        generatorKwh: kwh?.generatorKwh ?? null,
        ...(customersOf.get(region.code) ?? NO_CUSTOMERS)
      };
    })
  };
}
