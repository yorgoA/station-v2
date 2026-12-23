import type { SupabaseClient } from "@supabase/supabase-js";
import { parseMeterPhotoRef } from "../billing/meter-photos";
import { receivedDayKey } from "../payments/received-day";
import { readDollarRate } from "../settings/dollar-rate-store";
import { readCustomerChanges } from "./customer-changes";
import { joined, money, num, readAll, type Amount, type Joined } from "../today/rows";
import type {
  AccountBill,
  AccountCorrection,
  AccountPayment,
  AccountPaymentLine,
  CustomerAccount
} from "../types/corrections";

/**
 * One customer's bills, payments, corrections and detail changes, as the
 * manager's customer page shows them. Read-only: every amount is a column of a bill or a payment.
 * The corrections themselves are made by the database (migration 018).
 */

/** An address a browser can open; anything else in the receipt column is a reference, not a link. */
const OPENABLE = /^(https:\/\/|\/)/;

type BillRow = {
  id: string;
  month_key: string;
  billing_batch_id: string | null;
  previous_counter: Amount;
  new_counter: Amount;
  consumption_kwh: Amount;
  amount: Amount;
  paid_amount: Amount;
  remaining_amount: Amount;
};
type PaymentRow = {
  id: string;
  bill_id: string | null;
  amount: Amount;
  group_id: string | null;
  received_on: string | null;
  notes: string | null;
  created_at: string;
  method: string | null;
  receipt_image_url: string | null;
  recorded_by_user_id: string | null;
  is_advance: boolean | null;
};
type CorrectionRow = {
  id: string;
  kind: string;
  month_key: string | null;
  reason: string;
  before: unknown;
  after: unknown;
  created_at: string;
  app_users: Joined<{ display_name: string | null }>;
};

/** The corrections table comes with migration 018; before it the database does not know it. */
export function isCorrectionsNotInstalled(error: { code?: string; message?: string }): boolean {
  return (
    error.code === "42P01" || error.code === "42883" || error.code === "PGRST205" || error.code === "PGRST202"
  );
}

export async function buildCustomerAccount(
  supabase: SupabaseClient,
  customerId: string
): Promise<CustomerAccount | null> {
  const customerResult = await supabase
    .from("customers")
    .select("id, customer_number, full_name")
    .eq("id", customerId)
    .maybeSingle();
  if (customerResult.error) throw new Error(`Reading the customer failed: ${customerResult.error.message}`);
  if (!customerResult.data) return null;

  const [billRows, paymentRows, itemRows, correctionsResult, dollarRate, detailChanges] = await Promise.all([
    readAll<BillRow>("the customer's bills", (from, to) =>
      supabase
        .from("bills")
        .select(
          "id, month_key, billing_batch_id, previous_counter, new_counter, consumption_kwh, amount, paid_amount, remaining_amount"
        )
        .eq("customer_id", customerId)
        .order("month_key", { ascending: false })
        .range(from, to)
    ),
    readAll<PaymentRow>("the customer's payments", (from, to) =>
      supabase
        .from("payments")
        .select(
          "id, bill_id, amount, group_id, received_on, notes, created_at, method, receipt_image_url, recorded_by_user_id, is_advance"
        )
        .eq("customer_id", customerId)
        .order("created_at", { ascending: false })
        .order("id")
        .range(from, to)
    ),
    readAll<{ batch_id: string; counter_image_url: string | null }>("the meter photos", (from, to) =>
      supabase
        .from("billing_batch_items")
        .select("batch_id, counter_image_url")
        .eq("customer_id", customerId)
        .order("id")
        .range(from, to)
    ),
    supabase
      .from("corrections")
      .select("id, kind, month_key, reason, before, after, created_at, app_users(display_name)")
      .eq("customer_id", customerId)
      .order("created_at", { ascending: false })
      .limit(200),
    readDollarRate(supabase),
    readCustomerChanges(supabase, customerId)
  ]);

  let correctionsInstalled = true;
  if (correctionsResult.error) {
    if (!isCorrectionsNotInstalled(correctionsResult.error)) {
      throw new Error(`Reading the corrections failed: ${correctionsResult.error.message}`);
    }
    correctionsInstalled = false;
  }

  const photoByBatch = new Map<string, string>();
  for (const item of itemRows) {
    if (parseMeterPhotoRef(item.counter_image_url)) {
      photoByBatch.set(item.batch_id, String(item.counter_image_url));
    }
  }

  const monthByBill = new Map(billRows.map((bill) => [bill.id, bill.month_key]));
  const recordedHereByBill = new Map<string, number>();
  for (const payment of paymentRows) {
    if (payment.bill_id && payment.recorded_by_user_id) {
      recordedHereByBill.set(
        payment.bill_id,
        (recordedHereByBill.get(payment.bill_id) ?? 0) + num(payment.amount)
      );
    }
  }

  const bills: AccountBill[] = billRows.map((bill, index) => ({
    id: bill.id,
    monthKey: bill.month_key,
    previousCounter: num(bill.previous_counter),
    newCounter: num(bill.new_counter),
    kwh: num(bill.consumption_kwh),
    amount: num(bill.amount),
    paid: num(bill.paid_amount),
    remaining: num(bill.remaining_amount),
    madeHere: Boolean(bill.billing_batch_id),
    isLatest: index === 0,
    isFirst: index === billRows.length - 1,
    photo: bill.billing_batch_id ? (photoByBatch.get(bill.billing_batch_id) ?? "") : "",
    recordedHere: money(recordedHereByBill.get(bill.id) ?? 0)
  }));

  // The lines of one payment recorded here share a group; an old-system line stands alone.
  const paymentByKey = new Map<string, AccountPayment & { sortKey: string }>();
  for (const row of paymentRows) {
    const source: AccountPayment["source"] = row.recorded_by_user_id
      ? "app"
      : row.method === "correction"
        ? "credit"
        : "old";
    const key = source !== "old" && row.group_id ? `${source}:${row.group_id}` : row.id;
    const line: AccountPaymentLine = {
      monthKey: row.bill_id ? (monthByBill.get(row.bill_id) ?? null) : null,
      amount: num(row.amount),
      advance: Boolean(row.is_advance)
    };
    const receipt = (row.receipt_image_url ?? "").trim();
    const known = paymentByKey.get(key);
    if (known) {
      known.amount = money(known.amount + line.amount);
      known.lines.push(line);
      if (!known.receiptUrl && OPENABLE.test(receipt)) known.receiptUrl = receipt;
    } else {
      paymentByKey.set(key, {
        id: row.id,
        dayKey: receivedDayKey(row),
        amount: line.amount,
        lines: [line],
        receiptUrl: OPENABLE.test(receipt) ? receipt : null,
        source,
        sortKey: row.created_at
      });
    }
  }
  const payments: AccountPayment[] = [...paymentByKey.values()]
    .sort((a, b) => (b.dayKey ?? "").localeCompare(a.dayKey ?? "") || b.sortKey.localeCompare(a.sortKey))
    .map(({ sortKey: _sortKey, ...payment }) => ({
      ...payment,
      lines: payment.lines.sort(
        (a, b) => Number(a.advance) - Number(b.advance) || (a.monthKey ?? "").localeCompare(b.monthKey ?? "")
      )
    }));

  const corrections = ((correctionsResult.data ?? []) as CorrectionRow[])
    .filter((row) => row.kind === "reading" || row.kind === "payment" || row.kind === "paid_amount")
    .map(
      (row) =>
        ({
          id: row.id,
          kind: row.kind,
          monthKey: row.month_key,
          reason: row.reason,
          at: row.created_at,
          by: joined(row.app_users)?.display_name ?? null,
          before: row.before,
          after: row.after
        }) as AccountCorrection
    );

  return {
    customer: {
      id: String(customerResult.data.id),
      customerNumber: String(customerResult.data.customer_number ?? ""),
      fullName: String(customerResult.data.full_name ?? "")
    },
    dollarRate: dollarRate.rate,
    correctionsInstalled,
    bills,
    payments,
    corrections,
    detailChanges
  };
}
