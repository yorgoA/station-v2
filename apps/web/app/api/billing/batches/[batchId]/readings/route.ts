import { NextResponse } from "next/server";
import { serverError } from "../../../../../../lib/api/server-error";
import { requireRole } from "../../../../../../lib/auth/require-role";
import { billingTypeNeedsMeterReading } from "../../../../../../lib/billing/billing-types";
import { createSupabaseAdminClient } from "../../../../../../lib/supabase/server-admin";

type Body = { itemId?: string; newCounter?: number };

type Context = { params: { batchId: string } };

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** No meter counts this high: a larger number is a typing accident. */
const HIGHEST_COUNTER = 999_999_999;

/**
 * The manager corrects one meter reading while the month waits for approval.
 * Only the counter changes: the consumption follows from it, and the bill is
 * priced when the bills are posted, by the same rule as every other line.
 * Each correction leaves a line in the approvals history.
 */
export async function POST(request: Request, context: Context) {
  try {
    const auth = await requireRole(["manager"]);
    if ("response" in auth) return auth.response;

    const batchId = context.params.batchId;
    const body = (await request.json().catch(() => ({}))) as Body;
    if (!ID.test(batchId) || typeof body.itemId !== "string" || !ID.test(body.itemId)) {
      return NextResponse.json({ error: "This reading was not found." }, { status: 404 });
    }
    const newCounter = body.newCounter;
    if (typeof newCounter !== "number" || !Number.isFinite(newCounter) || newCounter < 0) {
      return NextResponse.json({ error: "Enter the counter as a number." }, { status: 400 });
    }
    if (newCounter > HIGHEST_COUNTER) {
      return NextResponse.json({ error: "This counter is too high to be a meter reading." }, { status: 400 });
    }

    const supabase = createSupabaseAdminClient();

    const { data: batch, error: batchError } = await supabase
      .from("billing_batches")
      .select("id, status")
      .eq("id", batchId)
      .maybeSingle();
    if (batchError) throw new Error(batchError.message);
    if (!batch) return NextResponse.json({ error: "This reading was not found." }, { status: 404 });
    if (batch.status !== "pending_review") {
      return NextResponse.json(
        {
          error:
            batch.status === "approved_posted"
              ? "These bills are already posted. A reading can no longer be changed here."
              : "These readings are back with the employee. A reading can be changed here once they are sent again."
        },
        { status: 409 }
      );
    }

    const { data: item, error: itemError } = await supabase
      .from("billing_batch_items")
      .select(
        "id, previous_counter, new_counter, consumption_kwh, billing_type_id_snapshot, customers!inner(customer_number)"
      )
      .eq("id", body.itemId)
      .eq("batch_id", batchId)
      .maybeSingle();
    if (itemError) throw new Error(itemError.message);
    if (!item) return NextResponse.json({ error: "This reading was not found." }, { status: 404 });

    const { data: billingType, error: billingTypeError } = await supabase
      .from("billing_types")
      .select("key")
      .eq("id", item.billing_type_id_snapshot)
      .maybeSingle();
    if (billingTypeError) throw new Error(billingTypeError.message);
    if (!billingTypeNeedsMeterReading(billingType?.key as string | undefined)) {
      return NextResponse.json(
        { error: "This customer pays a set amount: there is no meter reading to correct." },
        { status: 400 }
      );
    }

    const previousCounter = Number(item.previous_counter);
    const counterBefore = Number(item.new_counter);
    const kwhBefore = Number(item.consumption_kwh);
    if (newCounter < previousCounter) {
      return NextResponse.json(
        { error: `The counter cannot be lower than last month's (${previousCounter}).` },
        { status: 400 }
      );
    }
    const kwhAfter = Math.round((newCounter - previousCounter) * 100) / 100;
    if (newCounter === counterBefore) {
      return NextResponse.json({ ok: true, changed: false, newCounter, kwh: kwhBefore });
    }

    // Same columns, same meaning as when the employee sends the readings.
    const { error: updateError } = await supabase
      .from("billing_batch_items")
      .update({ new_counter: newCounter, consumption_kwh: kwhAfter, calculated_amount: kwhAfter })
      .eq("id", item.id)
      .eq("batch_id", batchId);
    if (updateError) {
      // The bills were posted in the meantime: the database refuses the change.
      if (/immutable/i.test(updateError.message)) {
        return NextResponse.json(
          { error: "These bills were just posted. The reading was not changed." },
          { status: 409 }
        );
      }
      throw new Error(updateError.message);
    }

    const customer = Array.isArray(item.customers) ? item.customers[0] : item.customers;
    const { error: eventError } = await supabase.from("billing_batch_events").insert({
      batch_id: batchId,
      from_status: "pending_review",
      to_status: "pending_review",
      actor_user_id: auth.actor.appUserId,
      note: `Reading corrected by the manager for ${customer?.customer_number ?? "a customer"}: counter ${counterBefore} -> ${newCounter} (${kwhBefore} kWh -> ${kwhAfter} kWh).`
    });
    if (eventError) throw new Error(eventError.message);

    return NextResponse.json({
      ok: true,
      changed: true,
      before: { newCounter: counterBefore, kwh: kwhBefore },
      newCounter,
      kwh: kwhAfter
    });
  } catch (error) {
    return serverError(error);
  }
}
