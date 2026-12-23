import { NextResponse } from "next/server";
import { serverError } from "../../../../lib/api/server-error";
import { requireRole } from "../../../../lib/auth/require-role";
import { buildBillsList } from "../../../../lib/manager/lists";
import { createSupabaseAdminClient } from "../../../../lib/supabase/server-admin";

// Live figures for one signed-in person: never prerendered, never cached.
export const dynamic = "force-dynamic";

/**
 * The bills behind the money numbers of the manager home. Manager only, read-only.
 * ?month=YYYY-MM (default: the newest month with bills) &region=<code> (default: all) &view=older (bills of earlier months not fully paid).
 */
export async function GET(request: Request) {
  try {
    const auth = await requireRole(["manager"]);
    if ("response" in auth) return auth.response;

    const { searchParams } = new URL(request.url);
    const list = await buildBillsList(createSupabaseAdminClient(), {
      view: searchParams.get("view") === "older" ? "older" : "month",
      monthKey: searchParams.get("month"),
      regionCode: searchParams.get("region")
    });
    return NextResponse.json(list, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return serverError(error);
  }
}
