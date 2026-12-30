import { cookies, headers } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { portalFor } from "../portal";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabasePublishableKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

export type SessionRole = "manager" | "employee" | "collector" | "owner";

export type SessionUser = {
  authUserId: string;
  email: string;
};

/** Route-handler-scoped Supabase client that reads the caller's auth cookies. */
export function createSupabaseRouteClient() {
  if (!supabaseUrl || !supabasePublishableKey) {
    throw new Error(
      "Missing Supabase public env vars. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY."
    );
  }
  const cookieStore = cookies();
  // On a subdomain of the portal, the session cookie is shared with it (see lib/portal.ts).
  const portal = portalFor(headers().get("host"));
  return createServerClient(supabaseUrl, supabasePublishableKey, {
    ...(portal ? { cookieOptions: { domain: portal.cookieDomain } } : {}),
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
      }
    }
  });
}

/**
 * Validates the caller's session against Supabase auth (not just trusting the
 * cookie). Returns null if there's no valid session.
 *
 * Deliberately returns identity only, no role: user_metadata is editable by the
 * signed-in user (supabase.auth.updateUser), so it must never drive
 * authorization. requireRole() reads the role from app_users instead.
 */
export async function getSessionUser(supabase = createSupabaseRouteClient()): Promise<SessionUser | null> {
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;

  return { authUserId: data.user.id, email: data.user.email ?? "" };
}

/**
 * True when the caller's session is refused for not having passed the device check ("Confirm
 * it's you" on the portal). The database decides, for the session the request comes with:
 * second_step_missing(), db/migrations/022_portal_device_check.sql.
 *
 * A database that has not had migration 022 yet has no such function, so no such check. Any
 * other error is thrown: without an answer nobody is let in.
 */
export async function isDeviceCheckMissing(supabase = createSupabaseRouteClient()): Promise<boolean> {
  const { data, error } = await supabase.rpc("second_step_missing");
  if (!error) return data === true;
  if (error.code === "PGRST202") return false;
  throw error;
}

/**
 * True when the caller's session is in "Employee view": the portal's owner, using the app with an
 * employee's rights until they switch back. The database decides, for the session the request
 * comes with: employee_view_on(), db/migrations/023_employee_view.sql.
 *
 * A database that has not had migration 023 yet has no such function, so no such view. Any other
 * error is thrown: rights are not guessed.
 */
export async function isEmployeeViewOn(supabase = createSupabaseRouteClient()): Promise<boolean> {
  const { data, error } = await supabase.rpc("employee_view_on");
  if (!error) return data === true;
  if (error.code === "PGRST202") return false;
  throw error;
}

/**
 * True for the one account the portal keeps its owner pages for. The database decides: it is the
 * account portal_presence_list() answers (db/migrations/017 and 023), asked here with the
 * caller's own session. So the email is written in one place only, and nobody else gets a yes:
 * no session, another account, or a database that cannot be reached all give false.
 */
export async function isPortalOwner(): Promise<boolean> {
  const supabase = createSupabaseRouteClient();
  const { error } = await supabase.rpc("portal_presence_list");
  return !error;
}

/**
 * True for an account that may see the portal's KPI page: the owner account above, and the
 * people that account put on the list from the portal's Users page ("KPIs" line). The database
 * decides (portal_kpi_allowed, db/migrations/023), asked with the caller's own session.
 *
 * A database that has not had migration 021 yet has no list: then only the owner account gets
 * a yes, as before.
 */
export async function isPortalKpiViewer(): Promise<boolean> {
  const supabase = createSupabaseRouteClient();
  const { data, error } = await supabase.rpc("portal_kpi_allowed");
  if (!error) return data === true;
  return isPortalOwner();
}
