import { NextResponse } from "next/server";
import {
  createSupabaseRouteClient,
  getSessionUser,
  isDeviceCheckMissing,
  type SessionRole
} from "../supabase/server-session";
import { createSupabaseAdminClient } from "../supabase/server-admin";
import { serverError } from "../api/server-error";

export type AuthorizedActor = {
  authUserId: string;
  email: string;
  role: SessionRole;
  /** app_users.id — use this for actor_user_id / reviewed_by_user_id / entered_by_user_id columns. */
  appUserId: string;
};

export type RequireRoleResult = { actor: AuthorizedActor } | { response: NextResponse };

/**
 * Validates the caller's Supabase session, resolves their app_users row
 * (matched by email), and checks the role stored on that row. app_users is the
 * only source of truth for authorization: only server code using the
 * service-role key can write it, unlike the user's own auth metadata.
 *
 * It also refuses a session that has not passed the device check, when the portal's Users page
 * says the check is required here (db/migrations/022_portal_device_check.sql). This is the only
 * place that does: every route that gives or changes something must come through here.
 *
 * Usage:
 *   const auth = await requireRole(["manager"]);
 *   if ("response" in auth) return auth.response;
 *   const { actor } = auth;
 */
export async function requireRole(allowedRoles: SessionRole[]): Promise<RequireRoleResult> {
  const session = createSupabaseRouteClient();
  const sessionUser = await getSessionUser(session);
  if (!sessionUser) {
    return { response: NextResponse.json({ error: "Not authenticated." }, { status: 401 }) };
  }

  const supabase = createSupabaseAdminClient();
  const [{ data: appUser, error }, deviceCheck] = await Promise.all([
    supabase.from("app_users").select("id, role, is_active").eq("email", sessionUser.email).maybeSingle(),
    isDeviceCheckMissing(session).then(
      (missing) => ({ missing, error: null }),
      (failure: unknown) => ({ missing: true, error: failure })
    )
  ]);
  if (error || deviceCheck.error) {
    return { response: serverError(error ?? deviceCheck.error) };
  }
  if (deviceCheck.missing) {
    return {
      response: NextResponse.json(
        { error: "Confirm it's you first: reload this page.", deviceCheck: true },
        { status: 403 }
      )
    };
  }
  if (!appUser) {
    return {
      response: NextResponse.json(
        {
          error: `No app_users record found for ${sessionUser.email}. Ask a manager to add your account on the portal's Users page.`
        },
        { status: 403 }
      )
    };
  }
  if (!appUser.is_active) {
    return {
      response: NextResponse.json(
        { error: "This account has been disabled. Contact a manager." },
        { status: 403 }
      )
    };
  }

  const role = appUser.role as SessionRole;
  if (!allowedRoles.includes(role)) {
    return {
      response: NextResponse.json(
        { error: `This action requires role: ${allowedRoles.join(" or ")}.` },
        { status: 403 }
      )
    };
  }

  return { actor: { ...sessionUser, role, appUserId: appUser.id as string } };
}
