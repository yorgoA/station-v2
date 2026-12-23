import type { SupabaseClient } from "@supabase/supabase-js";
import { receivedDayKey } from "../payments/received-day";
import { readDollarRate } from "../settings/dollar-rate-store";
import { readMonthFigures } from "../today/month-figures";
import { joined, money, num, readAll, unwrap, type Amount, type Joined, type RegionRow } from "../today/rows";
import type {
  ManagerBillRow,
  ManagerBillsList,
  ManagerFreeCustomerRow,
  ManagerListScope,
  ManagerLossList,
  ManagerPaymentRow,
  ManagerPaymentsList
} from "../types/manager-lists";

/**
 * The three lists opened from the numbers of the manager home. Read-only, and
 * no amount is recalculated: every figure is a column of a bill or a payment
 * exactly as posted. The energy of the month comes from readMonthFigures(),
 * the same code the manager home and /today use.
 */

const MONTH_KEY_PATTERN = /^[0-9]{4}-(0[1-9]|1[0-2])$/;
/** A difference under one hundredth of a pound is float dust, not money. */
const DUST = 0.005;
/** An address a browser can open; anything else in the receipt column is a reference, not a link. */
const OPENABLE = /^(https:\/\/|\/)/;

export type ManagerListOptions = { monthKey?: string | null; regionCode?: string | null };

type Scope = ManagerListScope & { allRegions: RegionRow[]; onlyRegion: RegionRow | null };

type CustomerRef = { id: string; customer_number: string | null; full_name: string | null };
type BillRow = {
  id: string;
  month_key: string;
  region_id: string;
  amount: Amount;
  paid_amount: Amount;
  remaining_amount: Amount;
  consumption_kwh: Amount;
  customers: Joined<CustomerRef>;
};
type PaymentRow = {
  id: string;
  bill_id: string | null;
  amount: Amount;
  method: string | null;
  receipt_image_url: string | null;
  received_on: string | null;
  notes: string | null;
  created_at: string;
  customers: Joined<CustomerRef>;
  bills: Joined<{ month_key: string; region_id: string }>;
};
type FreeBillRow = {
  region_id: string;
  consumption_kwh: Amount;
  customers: Joined<Omit<CustomerRef, "id"> & { is_free_customer: boolean | null }>;
};

/** The month and region a list is for. With no month asked, the newest month with bills. */
async function readScope(supabase: SupabaseClient, options: ManagerListOptions): Promise<Scope> {
  const asked = options.monthKey && MONTH_KEY_PATTERN.test(options.monthKey) ? options.monthKey : null;
  const [regionsResult, latestBillResult, dollarRate] = await Promise.all([
    supabase.from("regions").select("id, code, name").eq("is_active", true).order("name"),
    asked
      ? Promise.resolve({ data: [{ month_key: asked }], error: null })
      : supabase.from("bills").select("month_key").order("month_key", { ascending: false }).limit(1),
    readDollarRate(supabase)
  ]);
  const allRegions = unwrap<RegionRow>("regions", regionsResult);
  const latest = unwrap<{ month_key: string }>("latest bill month", latestBillResult)[0]?.month_key;
  const onlyRegion = allRegions.find((region) => region.code === options.regionCode) ?? null;
  return {
    // Before the first posting there is no month with bills: the list is then empty.
    monthKey: latest ?? new Date().toISOString().slice(0, 7),
    region: onlyRegion?.code ?? "all",
    regions: allRegions.map((region) => ({ code: region.code, name: region.name })),
    dollarRate: dollarRate.rate,
    allRegions,
    onlyRegion
  };
}

function publicScope({ monthKey, region, regions, dollarRate }: Scope): ManagerListScope {
  return { monthKey, region, regions, dollarRate };
}

function regionNamer(scope: Scope): (id: string) => string {
  const byId = new Map(scope.allRegions.map((region) => [region.id, region.name]));
  return (id) => byId.get(id) ?? "Unknown region";
}

const BILL_COLUMNS =
  "id, month_key, region_id, amount, paid_amount, remaining_amount, consumption_kwh, customers!inner(id, customer_number, full_name)";

/**
 * "month": every bill of the month with an amount to pay (a free customer or
 * a monitor meter has a bill of 0, counted nowhere on the manager home).
 * "older": the bills of earlier months that are not fully paid.
 */
export async function buildBillsList(
  supabase: SupabaseClient,
  options: ManagerListOptions & { view?: "month" | "older" }
): Promise<ManagerBillsList> {
  const scope = await readScope(supabase, options);
  const view = options.view === "older" ? "older" : "month";
  const regionName = regionNamer(scope);

  const bills = await readAll<BillRow>("bills", (from, to) => {
    const base = supabase.from("bills").select(BILL_COLUMNS);
    const forView =
      view === "older"
        ? base.lt("month_key", scope.monthKey).gt("remaining_amount", 0)
        : base.eq("month_key", scope.monthKey).gt("amount", 0);
    return (scope.onlyRegion ? forView.eq("region_id", scope.onlyRegion.id) : forView)
      .order("id")
      .range(from, to);
  });

  const rows: ManagerBillRow[] = bills.map((bill) => {
    const customer = joined(bill.customers);
    return {
      id: bill.id,
      customerId: customer?.id ?? "",
      customerNumber: customer?.customer_number ?? "",
      customerName: customer?.full_name ?? "Unknown customer",
      regionName: regionName(bill.region_id),
      monthKey: bill.month_key,
      kwh: num(bill.consumption_kwh),
      billed: num(bill.amount),
      paid: num(bill.paid_amount),
      remaining: num(bill.remaining_amount)
    };
  });
  return { ...publicScope(scope), view, rows };
}

/**
 * The payments made on the bills of the month, and how they add up to what
 * those bills count as paid ("Collected" on the manager home). The two can
 * differ: a payment can be larger than its bill, and the old system marked
 * some bills as paid without keeping a payment.
 */
export async function buildPaymentsList(
  supabase: SupabaseClient,
  options: ManagerListOptions
): Promise<ManagerPaymentsList> {
  const scope = await readScope(supabase, options);
  const regionName = regionNamer(scope);

  const [payments, bills] = await Promise.all([
    readAll<PaymentRow>("payments", (from, to) => {
      const query = supabase
        .from("payments")
        .select(
          "id, bill_id, amount, method, receipt_image_url, received_on, notes, created_at, customers!inner(id, customer_number, full_name), bills!inner(month_key, region_id)"
        )
        .eq("bills.month_key", scope.monthKey);
      return (scope.onlyRegion ? query.eq("bills.region_id", scope.onlyRegion.id) : query)
        .order("id")
        .range(from, to);
    }),
    readAll<{ id: string; paid_amount: Amount }>("bills", (from, to) => {
      const query = supabase.from("bills").select("id, paid_amount").eq("month_key", scope.monthKey);
      return (scope.onlyRegion ? query.eq("region_id", scope.onlyRegion.id) : query)
        .order("id")
        .range(from, to);
    })
  ]);

  const receivedByBill = new Map<string, number>();
  for (const payment of payments) {
    const billId = payment.bill_id ?? "";
    receivedByBill.set(billId, (receivedByBill.get(billId) ?? 0) + num(payment.amount));
  }

  // Bill by bill: what its payments add up to, against what the bill counts as paid.
  const overByBill = new Map<string, number>();
  let overAmount = 0;
  let missingCount = 0;
  let missingAmount = 0;
  let collectedOnBills = 0;
  for (const bill of bills) {
    const counted = num(bill.paid_amount);
    const received = receivedByBill.get(bill.id) ?? 0;
    collectedOnBills += counted;
    if (received - counted > DUST) {
      overByBill.set(bill.id, money(received - counted));
      overAmount += received - counted;
    } else if (counted - received > DUST) {
      missingCount += 1;
      missingAmount += counted - received;
    }
  }

  const rows: ManagerPaymentRow[] = payments.map((payment) => {
    const customer = joined(payment.customers);
    const bill = joined(payment.bills);
    const receipt = (payment.receipt_image_url ?? "").trim();
    return {
      id: payment.id,
      receivedDayKey: receivedDayKey(payment),
      customerId: customer?.id ?? "",
      customerNumber: customer?.customer_number ?? "",
      customerName: customer?.full_name ?? "Unknown customer",
      regionName: regionName(bill?.region_id ?? ""),
      amount: num(payment.amount),
      method: payment.method,
      receiptUrl: OPENABLE.test(receipt) ? receipt : null,
      overBill: overByBill.get(payment.bill_id ?? "") ?? 0
    };
  });

  return {
    ...publicScope(scope),
    rows,
    check: {
      received: money(payments.reduce((sum, payment) => sum + num(payment.amount), 0)),
      collectedOnBills: money(collectedOnBills),
      overBills: { count: overByBill.size, amount: money(overAmount) },
      paidWithoutPayment: { count: missingCount, amount: money(missingAmount) }
    }
  };
}

/**
 * Where the energy of the month went: by generator, then the free customers
 * it was given to. Monitor meters have their own list on the page; they are
 * never added to a customer total.
 */
export async function buildLossList(
  supabase: SupabaseClient,
  options: ManagerListOptions
): Promise<ManagerLossList> {
  const scope = await readScope(supabase, options);
  const regionName = regionNamer(scope);

  const [figures, freeBills, tariffResult] = await Promise.all([
    readMonthFigures(supabase, scope.monthKey, scope.allRegions, scope.onlyRegion?.id),
    readAll<FreeBillRow>("free customers", (from, to) => {
      const query = supabase
        .from("bills")
        .select(
          "id, region_id, consumption_kwh, customers!inner(customer_number, full_name, is_free_customer)"
        )
        .eq("month_key", scope.monthKey)
        .eq("customers.is_free_customer", true)
        .gt("consumption_kwh", 0);
      return (scope.onlyRegion ? query.eq("region_id", scope.onlyRegion.id) : query)
        .order("id")
        .range(from, to);
    }),
    supabase.from("monthly_kwh_tariffs").select("kwh_price").eq("month_key", scope.monthKey)
  ]);
  const kwhPrice = num(
    unwrap<{ kwh_price: Amount }>("the month's price", tariffResult)[0]?.kwh_price ?? null
  );

  const freeCustomers: ManagerFreeCustomerRow[] = freeBills
    .map((bill) => {
      const customer = joined(bill.customers);
      return {
        customerNumber: customer?.customer_number ?? "",
        customerName: customer?.full_name ?? "Unknown customer",
        regionName: regionName(bill.region_id),
        kwh: num(bill.consumption_kwh)
      };
    })
    // A monitor meter ("M-") is not a free customer: see readMonthFigures().
    .filter((row) => !row.customerNumber.startsWith("M-"))
    .sort((a, b) => b.kwh - a.kwh || a.customerName.localeCompare(b.customerName));

  return {
    ...publicScope(scope),
    energy: figures.energy,
    freeCustomers,
    kwhPrice: kwhPrice > 0 ? kwhPrice : null
  };
}
