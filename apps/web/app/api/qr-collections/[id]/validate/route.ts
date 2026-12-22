import { NextResponse } from "next/server";
import { serverError } from "../../../../../lib/api/server-error";
import { createSupabaseAdminClient } from "../../../../../lib/supabase/server-admin";
import { requireRole } from "../../../../../lib/auth/require-role";

type ValidateBody = {
  customerNumber?: string;
  monthKey?: string;
  collectedAmount?: number;
  currency?: "LBP" | "USD";
  modificationReason?: string;
};

type Context = { params: { id: string } };

type ValidationResult = {
  payment_id: string;
  amount_lbp: number;
  collected_amount: number;
  currency: "LBP" | "USD";
  usd_rate: number | null;
};

/**
 * Confirms a collector log as a payment. Everything happens inside the
 * database function validate_qr_collection() (migration 015), in one
 * transaction: the payment is recorded and the log is marked validated, or
 * nothing changes. Dollars are converted at the month's saved rate there.
 */
export async function POST(request: Request, context: Context) {
  try {
    const auth = await requireRole(["manager", "employee"]);
    if ("response" in auth) return auth.response;

    const body = ((await request.json().catch(() => null)) ?? {}) as ValidateBody;
    if (
      body.collectedAmount !== undefined &&
      !(typeof body.collectedAmount === "number" && Number.isFinite(body.collectedAmount))
    ) {
      return NextResponse.json({ error: "Collected amount must be a number." }, { status: 400 });
    }

    const supabase = createSupabaseAdminClient();
    const { data, error } = await supabase.rpc("validate_qr_collection", {
      p_log_id: context.params.id,
      p_customer_number: body.customerNumber ?? null,
      p_month_key: body.monthKey ?? null,
      p_collected_amount: body.collectedAmount ?? null,
      p_currency: body.currency ?? null,
      p_modification_reason: body.modificationReason ?? null,
      p_actor_user_id: auth.actor.appUserId
    });
    if (error) {
      // P0001 / P0002 are the function's own refusals: their text is written for the employee.
      if (error.code === "P0002") return NextResponse.json({ error: error.message }, { status: 404 });
      if (error.code === "P0001") return NextResponse.json({ error: error.message }, { status: 400 });
      if (error.code === "PGRST202" || error.code === "42883") {
        return NextResponse.json(
          {
            error:
              "Confirming collections needs a database update that is not installed yet (migration 015). Nothing was recorded."
          },
          { status: 503 }
        );
      }
      return serverError(error);
    }

    const result = data as ValidationResult;
    return NextResponse.json({
      ok: true,
      recordedAmountLbp: Number(result.amount_lbp),
      collectedAmount: Number(result.collected_amount),
      currency: result.currency,
      usdRate: result.usd_rate === null ? null : Number(result.usd_rate)
    });
  } catch (error) {
    return serverError(error);
  }
}
