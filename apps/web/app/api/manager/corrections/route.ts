import { NextResponse } from "next/server";
import { serverError } from "../../../../lib/api/server-error";
import { requireRole } from "../../../../lib/auth/require-role";
import { isCorrectionsNotInstalled } from "../../../../lib/manager/customer-account";
import { createSupabaseAdminClient } from "../../../../lib/supabase/server-admin";
import type { CorrectionRequest } from "../../../../lib/types/corrections";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** No meter counts this high: a larger number is a typing accident. */
const HIGHEST_COUNTER = 999_999_999;
/** In LBP. No bill or payment of one customer comes near it. */
const HIGHEST_AMOUNT = 100_000_000_000;
/** What the database raises on purpose, in words meant for the person correcting. */
const SAID_BY_THE_DATABASE = "P0001";

const isId = (value: unknown): value is string => typeof value === "string" && ID.test(value);
const isAmount = (value: unknown, highest: number): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= highest;
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

/**
 * The manager corrects a posted reading, a payment recorded in the app, or
 * what an old-system bill counts as paid. A reason is required each time.
 * The database does the work in one step and keeps the before and the after
 * (correct_bill_reading(), correct_payment(), correct_bill_paid(): migration 018).
 * { kind: "reading", preview: true } works the corrected bill out and writes nothing.
 */
export async function POST(request: Request) {
  try {
    const auth = await requireRole(["manager"]);
    if ("response" in auth) return auth.response;

    const body = (await request.json().catch(() => ({}))) as Partial<CorrectionRequest>;
    const preview = body.kind === "reading" && body.preview === true;
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!preview && reason.length < 3) return bad("Say why, in a few words: it is kept with the correction.");
    if (reason.length > 300) return bad("Keep the reason under 300 characters.");

    const supabase = createSupabaseAdminClient();
    const actor = auth.actor.appUserId;
    let call;

    if (body.kind === "reading") {
      if (!isId(body.billId)) return bad("This bill was not found.", 404);
      if (!isAmount(body.newCounter, HIGHEST_COUNTER)) return bad("Enter the counter as a number.");
      if (body.previousCounter !== undefined && !isAmount(body.previousCounter, HIGHEST_COUNTER)) {
        return bad("Enter the counter before as a number.");
      }
      call = supabase.rpc("correct_bill_reading", {
        p_bill_id: body.billId,
        p_new_counter: body.newCounter,
        p_previous_counter: body.previousCounter ?? null,
        p_reason: reason,
        p_actor_user_id: actor,
        p_dry_run: preview
      });
    } else if (body.kind === "payment") {
      if (!isId(body.paymentId)) return bad("This payment was not found.", 404);
      if (!isAmount(body.amount, HIGHEST_AMOUNT)) return bad("Enter the amount received as a number.");
      call = supabase.rpc("correct_payment", {
        p_payment_id: body.paymentId,
        p_new_amount: body.amount,
        p_reason: reason,
        p_actor_user_id: actor
      });
    } else if (body.kind === "paid_amount") {
      if (!isId(body.billId)) return bad("This bill was not found.", 404);
      if (!isAmount(body.paid, HIGHEST_AMOUNT)) return bad("Enter the paid amount as a number.");
      call = supabase.rpc("correct_bill_paid", {
        p_bill_id: body.billId,
        p_paid: body.paid,
        p_reason: reason,
        p_actor_user_id: actor
      });
    } else {
      return bad("Unknown correction.");
    }

    const { data, error } = await call;
    if (error) {
      if (error.code === SAID_BY_THE_DATABASE) return bad(error.message);
      if (isCorrectionsNotInstalled(error)) {
        return bad(
          "Corrections need a database update that is not installed yet (migration 018). Nothing was changed.",
          503
        );
      }
      throw new Error(`Correction failed: ${error.message}`);
    }
    return NextResponse.json(data ?? { changed: false });
  } catch (error) {
    return serverError(error);
  }
}
