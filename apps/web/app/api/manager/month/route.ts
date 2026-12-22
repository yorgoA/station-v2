import { NextResponse } from "next/server";
import { serverError } from "../../../../lib/api/server-error";
import { requireRole } from "../../../../lib/auth/require-role";
import { buildManagerMonth } from "../../../../lib/manager/month-summary";
import { createSupabaseAdminClient } from "../../../../lib/supabase/server-admin";

// Live figures for one signed-in person: never prerendered, never cached.
export const dynamic = "force-dynamic";

/**
 * The manager home: the chosen month at a glance. Read-only.
 * ?month=YYYY-MM (default: the newest month with bills) &region=<code> (default: all).
 */
export async function GET(request: Request) {
  try {
    const auth = await requireRole(["manager"]);
    if ("response" in auth) return auth.response;

    const { searchParams } = new URL(request.url);
    const summary = await buildManagerMonth(createSupabaseAdminClient(), {
      monthKey: searchParams.get("month"),
      regionCode: searchParams.get("region")
    });
    return NextResponse.json(summary, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return serverError(error);
  }
}
