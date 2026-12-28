import { fromPortal, preflight, refused, reply } from "../../../../lib/portal-api";
import { MONTH_KEY_PATTERN, readPortalKpis } from "../../../../lib/portal-kpis";
import { createSupabaseAdminClient } from "../../../../lib/supabase/server-admin";
import { isPortalKpiViewer } from "../../../../lib/supabase/server-session";

// The portal's KPI page puts the figures of the apps side by side. This is what Electricity
// gives it: one billing month, per region. It only reads, and nothing here can change a bill.
//
//   GET ?month=2026-12
//
// For the portal's owner account, and the people that account lets see the KPI page from the
// portal's Users page (see isPortalKpiViewer): a manager or an owner of this app who is not one
// of them is refused like anyone else. And only from a page of the portal (see lib/portal-api.ts).

export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export async function GET(request: Request) {
  if (!fromPortal(request)) return refused(request);
  if (!(await isPortalKpiViewer())) return reply(request, { error: "Not available for this account." }, 403);

  const month = new URL(request.url).searchParams.get("month") ?? "";
  if (!MONTH_KEY_PATTERN.test(month)) {
    return reply(request, { error: "Give the month as YYYY-MM, for example 2026-12." }, 400);
  }

  try {
    return reply(request, await readPortalKpis(createSupabaseAdminClient(), month));
  } catch (error) {
    // The real error stays in the server's log; the page only learns that it failed.
    console.error(error);
    return reply(request, { error: "Something went wrong. Please try again." }, 500);
  }
}
