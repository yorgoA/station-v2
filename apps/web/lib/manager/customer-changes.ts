import type { SupabaseClient } from "@supabase/supabase-js";
import { joined, num, type Amount, type Joined } from "../today/rows";
import type { DetailChange, DetailField, DetailValue } from "../types/corrections";

/**
 * The history of changes to a customer's details (migration 019).
 *
 * A route that changes a customer reads the details before and after its
 * write and hands both here; one row is kept when something differs. The
 * differences are worked out from what the database holds, never from what the
 * browser says it changed.
 */

export type CustomerDetails = Record<DetailField, DetailValue>;

/** The order the changes of one save are listed in. */
export const DETAIL_FIELDS: DetailField[] = [
  "fullName",
  "customerNumber",
  "phone",
  "boxNumber",
  "building",
  "status",
  "billingType",
  "subscribedAmpere",
  "fixedMonthlyAmount",
  "startingCounter",
  "discountValue",
  "discountPercent",
  "linkedCustomers"
];

type DetailsRow = {
  id: string;
  customer_number: string | null;
  full_name: string | null;
  phone: string | null;
  box_number: string | null;
  building: string | null;
  status: string | null;
  is_free_customer: boolean | null;
  monitor_id: string | null;
  subscribed_ampere: Amount;
  fixed_monthly_amount: Amount;
  starting_counter: Amount;
  discount_value: Amount;
  discount_percent: Amount;
  billing_types: Joined<{ key: string | null }>;
};

/** The table comes with migration 019; before it the database does not know it. */
function isHistoryNotInstalled(error: { code?: string }): boolean {
  return error.code === "42P01" || error.code === "PGRST205";
}

/** A customer's details as the history names them, or null when there is no such customer. */
export async function readCustomerDetails(
  supabase: SupabaseClient,
  customerId: string
): Promise<CustomerDetails | null> {
  const { data, error } = await supabase
    .from("customers")
    .select(
      "id, customer_number, full_name, phone, box_number, building, status, is_free_customer, monitor_id, subscribed_ampere, fixed_monthly_amount, starting_counter, discount_value, discount_percent, billing_types(key)"
    )
    .eq("id", customerId)
    .maybeSingle();
  if (error) throw new Error(`Reading the customer's details failed: ${error.message}`);
  if (!data) return null;
  const row = data as DetailsRow;

  // A monitor's own row ("M-...") is the one its linked customers are edited from.
  let linkedCustomers: string | null = null;
  if (String(row.customer_number ?? "").startsWith("M-")) {
    linkedCustomers = "";
    if (row.monitor_id) {
      const linked = await supabase
        .from("customers")
        .select("customer_number")
        .eq("monitor_id", row.monitor_id)
        .neq("id", customerId)
        .not("customer_number", "like", "M-%")
        .order("customer_number");
      if (linked.error) throw new Error(`Reading the linked customers failed: ${linked.error.message}`);
      linkedCustomers = (linked.data ?? []).map((other) => String(other.customer_number ?? "")).join(", ");
    }
  }

  return {
    fullName: String(row.full_name ?? ""),
    customerNumber: String(row.customer_number ?? ""),
    phone: String(row.phone ?? ""),
    boxNumber: String(row.box_number ?? ""),
    building: String(row.building ?? ""),
    status: String(row.status ?? ""),
    billingType: row.is_free_customer ? "free" : String(joined(row.billing_types)?.key ?? ""),
    subscribedAmpere: row.subscribed_ampere == null ? null : num(row.subscribed_ampere),
    fixedMonthlyAmount: num(row.fixed_monthly_amount),
    startingCounter: num(row.starting_counter),
    discountValue: num(row.discount_value),
    discountPercent: num(row.discount_percent),
    linkedCustomers
  };
}

export function diffCustomerDetails(before: CustomerDetails, after: CustomerDetails): DetailChange[] {
  return DETAIL_FIELDS.filter((field) => before[field] !== after[field]).map((field) => ({
    field,
    before: before[field],
    after: after[field]
  }));
}

/**
 * Keeps what a save changed. Call it after the write, with the details read
 * before it. Returns false only when a change was made and could not be kept,
 * so the caller can say so: the save itself is already done and stays.
 */
export async function keepCustomerChange(
  supabase: SupabaseClient,
  input: { customerId: string; before: CustomerDetails | null; actorUserId: string }
): Promise<boolean> {
  if (!input.before) return true;
  try {
    const after = await readCustomerDetails(supabase, input.customerId);
    if (!after) return true;
    const changes = diffCustomerDetails(input.before, after);
    if (changes.length === 0) return true;
    const { error } = await supabase
      .from("customer_changes")
      .insert({ customer_id: input.customerId, changes, actor_user_id: input.actorUserId });
    if (!error || isHistoryNotInstalled(error)) return true;
    console.error("A customer change could not be added to the history.", error.message);
    return false;
  } catch (error) {
    console.error("A customer change could not be added to the history.", error);
    return false;
  }
}

type ChangeRow = {
  id: string;
  changes: unknown;
  created_at: string;
  app_users: Joined<{ display_name: string | null }>;
};

function readValue(value: unknown): DetailValue {
  return typeof value === "string" || typeof value === "number" ? value : null;
}

/** The kept changes of one customer, latest first. Empty when the table is not installed yet. */
export async function readCustomerChanges(supabase: SupabaseClient, customerId: string) {
  const { data, error } = await supabase
    .from("customer_changes")
    .select("id, changes, created_at, app_users(display_name)")
    .eq("customer_id", customerId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) {
    if (isHistoryNotInstalled(error)) return [];
    throw new Error(`Reading the customer's changes failed: ${error.message}`);
  }
  const known = new Set<string>(DETAIL_FIELDS);
  return ((data ?? []) as ChangeRow[]).map((row) => ({
    id: row.id,
    at: row.created_at,
    by: joined(row.app_users)?.display_name ?? null,
    changes: (Array.isArray(row.changes) ? row.changes : [])
      .filter(
        (change): change is { field: DetailField; before?: unknown; after?: unknown } =>
          typeof change === "object" &&
          change !== null &&
          known.has(String((change as { field?: unknown }).field))
      )
      .map((change) => ({
        field: change.field,
        before: readValue(change.before),
        after: readValue(change.after)
      }))
  }));
}
