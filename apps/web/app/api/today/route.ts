import { NextResponse } from "next/server";
import { serverError } from "../../../lib/api/server-error";
import { requireRole } from "../../../lib/auth/require-role";
import { createSupabaseAdminClient } from "../../../lib/supabase/server-admin";
import { buildTodaySummary } from "../../../lib/today/summary";
import type { TodayResponse } from "../../../lib/types/today";

// Live figures for one signed-in person: never prerendered, never cached.
export const dynamic = "force-dynamic";

/**
 * The one endpoint an owner account can call. It only reads; an owner has no
 * route that writes, because no other route lists the role.
 */
export async function GET(request: Request) {
  try {
    const auth = await requireRole(["owner", "manager"]);
    if ("response" in auth) return auth.response;

    // ?region=<code> limits the figures to one station (default: all of them).
    const regionCode = new URL(request.url).searchParams.get("region");
    const summary = await buildTodaySummary(createSupabaseAdminClient(), new Date(), { regionCode });
    const body: TodayResponse = {
      ...summary,
      viewerRole: auth.actor.role === "manager" ? "manager" : "owner"
    };
    return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return serverError(error);
  }
}
