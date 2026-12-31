import { type createSupabaseAdminClient } from "../supabase/server-admin";

type Customer = { customer_number: string; full_name: string };

/**
 * The other customer whose payment already has this photo, or null. A receipt
 * proves one customer's payment; the same customer may use it again (one
 * receipt for several payments, or a payment entered again after a correction).
 */
export async function findOtherCustomerWithReceipt(
  supabase: ReturnType<typeof createSupabaseAdminClient>,
  receiptImageUrl: string,
  customerId: string
): Promise<Customer | null> {
  const { data, error } = await supabase
    .from("payments")
    .select("customers!inner(customer_number, full_name)")
    .eq("receipt_image_url", receiptImageUrl)
    .neq("customer_id", customerId)
    .limit(1);
  if (error) throw new Error(error.message);
  const customer = data?.[0]?.customers as Customer | Customer[] | undefined;
  return (Array.isArray(customer) ? customer[0] : customer) ?? null;
}
