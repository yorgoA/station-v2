import { NextResponse } from "next/server";
import {
  createSupabaseRouteClient,
  getSessionUser,
  isDeviceCheckMissing,
  isEmployeeViewOn,
  type SessionRole
} from "../supabase/server-session";
import { createSupabaseAdminClient } from "../supabase/server-admin";
import { serverError } from "../api/server-error";

export type AuthorizedActor = {
  authUserId: string;
  email: string;
  /** What the person may do now: "employee" for the owner in employee view, whatever their account says. */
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
 * The portal's owner in "Employee view" is an employee here, and only that
 * (db/migrations/023_employee_view.sql).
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
  const [{ data: appUser, error }, checks] = await Promise.all([
    supabase.from("app_users").select("id, role, is_active").eq("email", sessionUser.email).maybeSingle(),
    Promise.all([isDeviceCheckMissing(session), isEmployeeViewOn(session)]).then(
      ([deviceCheckMissing, employeeView]) => ({ deviceCheckMissing, employeeView, error: null }),
      (failure: unknown) => ({ deviceCheckMissing: true, employeeView: true, error: failure })
    )
  ]);
  if (error || checks.error) {
    return { response: serverError(error ?? checks.error) };
  }
  if (checks.deviceCheckMissing) {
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

  const ownRole = appUser.role as SessionRole;
  const role = ownRole === "manager" && checks.employeeView ? "employee" : ownRole;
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
