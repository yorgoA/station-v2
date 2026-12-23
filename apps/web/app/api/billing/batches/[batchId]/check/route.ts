import { NextResponse } from "next/server";
import { serverError } from "../../../../../../lib/api/server-error";
import { requireRole } from "../../../../../../lib/auth/require-role";
import { buildReadingsCheck } from "../../../../../../lib/billing/readings-check";
import { createSupabaseAdminClient } from "../../../../../../lib/supabase/server-admin";

export const dynamic = "force-dynamic";

const BATCH_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Context = { params: { batchId: string } };

/**
 * The manager's check of a month's readings: the unusual lines, what each bill
 * will be, and the total against last month. Read-only.
 * `?summary=1` leaves the lines out (the Approvals page only needs the counts).
 */
export async function GET(request: Request, context: Context) {
  try {
    const auth = await requireRole(["manager"]);
    if ("response" in auth) return auth.response;

    const batchId = context.params.batchId;
    if (!BATCH_ID.test(batchId)) {
      return NextResponse.json({ error: "These readings were not found." }, { status: 404 });
    }
    const summaryOnly = new URL(request.url).searchParams.get("summary") === "1";

    const check = await buildReadingsCheck(createSupabaseAdminClient(), batchId, { summaryOnly });
    if (!check) return NextResponse.json({ error: "These readings were not found." }, { status: 404 });
    return NextResponse.json(check);
  } catch (error) {
    return serverError(error);
  }
}
