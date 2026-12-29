import { requireRole } from "../../../../../lib/auth/require-role";
import { resetAccountDevices, unblockAccount } from "../../../../../lib/device-check";
import {
  forPortal,
  fromPortal,
  handlerRequest,
  preflight,
  problem,
  refused,
  reply
} from "../../../../../lib/portal-api";
import { DELETE as removeAccount, PATCH as changeAccount } from "../../../settings/accounts/[userId]/route";

// One account, for the portal's "Users" page (see ../route.ts). Manager only: the handlers of
// Settings -> Accounts check it and do the work.
//
//   PATCH   { role?, password? }: change the role, set a new password, or both
//           { secondStep }: the device check (lib/device-check.ts). "unblock" lets the person in
//           with the password alone until midnight; "reset" forgets their devices
//   DELETE  remove the account (it can no longer sign in; its past entries stay)

type Context = { params: { id: string } };

export const OPTIONS = preflight;

export async function PATCH(request: Request, context: Context) {
  if (!fromPortal(request)) return refused(request);

  let body: { role?: unknown; password?: unknown; secondStep?: unknown };
  try {
    body = await request.json();
  } catch {
    return reply(request, { error: "The request could not be read." }, 400);
  }
  if (body.secondStep !== undefined) {
    if (body.secondStep !== "unblock" && body.secondStep !== "reset") {
      return reply(request, { error: "The request could not be read." }, 400);
    }
    const auth = await requireRole(["manager"]);
    if ("response" in auth) return forPortal(request, auth.response);
    try {
      if (body.secondStep === "unblock") await unblockAccount(context.params.id, auth.actor.authUserId);
      else await resetAccountDevices(context.params.id);
      return reply(request, { ok: true });
    } catch (error) {
      return reply(request, { error: problem(error, "The account was not changed.") }, 400);
    }
  }
  if (body.password !== undefined && typeof body.password !== "string") {
    return reply(request, { error: "The password could not be read." }, 400);
  }

  const response = await changeAccount(
    handlerRequest(request, "PATCH", {
      ...(body.role !== undefined ? { role: body.role } : {}),
      ...(body.password !== undefined ? { newPassword: body.password } : {})
    }),
    { params: { userId: context.params.id } }
  );
  return forPortal(request, response);
}

export async function DELETE(request: Request, context: Context) {
  if (!fromPortal(request)) return refused(request);
  const response = await removeAccount(handlerRequest(request, "DELETE"), {
    params: { userId: context.params.id }
  });
  return forPortal(request, response);
}
