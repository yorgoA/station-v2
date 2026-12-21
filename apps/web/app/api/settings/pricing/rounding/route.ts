import { NextResponse } from "next/server";
import { serverError } from "../../../../../lib/api/server-error";
import { createSupabaseAdminClient } from "../../../../../lib/supabase/server-admin";
import { requireRole } from "../../../../../lib/auth/require-role";

type PutBody = { enabled: boolean; step?: number };

/** Turns rounding of bill totals on or off. Affects batches approved afterwards only. */
export async function PUT(request: Request) {
  try {
    const auth = await requireRole(["manager"]);
    if ("response" in auth) return auth.response;

    const body = (await request.json()) as PutBody;
    if (typeof body.enabled !== "boolean") {
      return NextResponse.json({ error: "enabled must be true or false." }, { status: 400 });
    }
    if (body.step !== undefined && (!Number.isInteger(body.step) || body.step <= 0)) {
      return NextResponse.json({ error: "step must be a positive whole number." }, { status: 400 });
    }

    const supabase = createSupabaseAdminClient();
    const payload: Record<string, unknown> = {
      id: true,
      rounding_enabled: body.enabled,
      updated_by_user_id: auth.actor.appUserId,
      updated_at: new Date().toISOString()
    };
    if (body.step !== undefined) payload.rounding_step = body.step;

    const { error } = await supabase.from("billing_settings").upsert(payload, { onConflict: "id" });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    return NextResponse.json({ ok: true });
  } catch (error) {
    return serverError(error);
  }
}
