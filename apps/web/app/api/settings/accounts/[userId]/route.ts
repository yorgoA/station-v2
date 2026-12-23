import { NextResponse } from "next/server";
import { serverError } from "../../../../../lib/api/server-error";
import { createSupabaseAdminClient } from "../../../../../lib/supabase/server-admin";
import { requireRole } from "../../../../../lib/auth/require-role";
import { ACCOUNT_ROLES, describeRoleSaveError, type AccountRole } from "../../../../../lib/auth/role-home";

type PatchBody = {
  fullName?: string;
  role?: AccountRole;
  isActive?: boolean;
  newPassword?: string;
};

type Context = { params: { userId: string } };

export async function PATCH(request: Request, context: Context) {
  try {
    const auth = await requireRole(["manager"]);
    if ("response" in auth) return auth.response;

    const targetUserId = context.params.userId;
    const body = (await request.json()) as PatchBody;
    const supabase = createSupabaseAdminClient();

    const { data: targetUser, error: getUserError } = await supabase.auth.admin.getUserById(targetUserId);
    if (getUserError || !targetUser?.user) {
      return NextResponse.json({ error: "Account not found." }, { status: 404 });
    }
    const targetEmail = (targetUser.user.email ?? "").toLowerCase();

    if (targetEmail === auth.actor.email.toLowerCase() && body.isActive === false) {
      return NextResponse.json({ error: "You can't disable your own account." }, { status: 400 });
    }

    if (body.role !== undefined && !ACCOUNT_ROLES.includes(body.role)) {
      return NextResponse.json({ error: "Invalid role." }, { status: 400 });
    }
    if (body.newPassword !== undefined && body.newPassword.length < 8) {
      return NextResponse.json({ error: "Password must be at least 8 characters." }, { status: 400 });
    }

    if (body.role !== undefined || body.newPassword) {
      const { error: updateAuthError } = await supabase.auth.admin.updateUserById(targetUserId, {
        ...(body.role !== undefined
          ? { user_metadata: { ...targetUser.user.user_metadata, role: body.role } }
          : {}),
        ...(body.newPassword ? { password: body.newPassword } : {})
      });
      if (updateAuthError) return NextResponse.json({ error: updateAuthError.message }, { status: 400 });
    }

    const appUserPayload: Record<string, unknown> = {};
    if (body.fullName !== undefined) appUserPayload.display_name = body.fullName.trim();
    if (body.role !== undefined) appUserPayload.role = body.role;
    if (body.isActive !== undefined) appUserPayload.is_active = body.isActive;

    if (Object.keys(appUserPayload).length > 0) {
      const { data: updatedRows, error: updateError } = await supabase
        .from("app_users")
        .update(appUserPayload)
        .eq("email", targetEmail)
        .select("id");
      let appUserError = updateError;
      // A sign-in account with no app_users row (made outside Settings -> Accounts) cannot use
      // the app, and the update above changes nothing. Give it its row now, so the change is real.
      if (!appUserError && (updatedRows ?? []).length === 0) {
        const { error: insertError } = await supabase.from("app_users").insert({
          role: body.role ?? "employee",
          display_name: body.fullName?.trim() || targetEmail,
          email: targetEmail,
          is_active: body.isActive ?? true
        });
        appUserError = insertError;
      }
      if (appUserError) {
        // The role is stored twice (sign-in profile above, app_users here).
        // If this half fails, put the sign-in role back so the two never disagree.
        if (body.role !== undefined) {
          await supabase.auth.admin.updateUserById(targetUserId, {
            user_metadata: targetUser.user.user_metadata
          });
        }
        return NextResponse.json({ error: describeRoleSaveError(appUserError.message) }, { status: 500 });
      }
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    return serverError(error);
  }
}

export async function DELETE(_request: Request, context: Context) {
  try {
    const auth = await requireRole(["manager"]);
    if ("response" in auth) return auth.response;

    const targetUserId = context.params.userId;
    const supabase = createSupabaseAdminClient();

    const { data: targetUser, error: getUserError } = await supabase.auth.admin.getUserById(targetUserId);
    if (getUserError || !targetUser?.user) {
      return NextResponse.json({ error: "Account not found." }, { status: 404 });
    }
    const targetEmail = (targetUser.user.email ?? "").toLowerCase();

    if (targetEmail === auth.actor.email.toLowerCase()) {
      return NextResponse.json({ error: "You can't delete your own account." }, { status: 400 });
    }

    // Deactivate in app_users first (never hard-delete the row -- it's referenced by
    // FK from billing_batches/payments/etc. as an audit trail of who approved/recorded what).
    const { error: appUserError } = await supabase
      .from("app_users")
      .update({ is_active: false })
      .eq("email", targetEmail);
    if (appUserError) return NextResponse.json({ error: appUserError.message }, { status: 500 });

    const { error: deleteAuthError } = await supabase.auth.admin.deleteUser(targetUserId);
    if (deleteAuthError) return NextResponse.json({ error: deleteAuthError.message }, { status: 500 });

    return NextResponse.json({ ok: true });
  } catch (error) {
    return serverError(error);
  }
}
