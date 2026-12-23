import {
  forPortal,
  fromPortal,
  handlerRequest,
  preflight,
  refused,
  reply
} from "../../../../../lib/portal-api";
import { DELETE as removeAccount, PATCH as changeAccount } from "../../../settings/accounts/[userId]/route";

// One account, for the portal's "Users" page (see ../route.ts). Manager only: the handlers of
// Settings -> Accounts check it and do the work.
//
//   PATCH   { role?, password? }: change the role, set a new password, or both
//   DELETE  remove the account (it can no longer sign in; its past entries stay)

type Context = { params: { id: string } };

export const OPTIONS = preflight;

export async function PATCH(request: Request, context: Context) {
  if (!fromPortal(request)) return refused(request);

  let body: { role?: unknown; password?: unknown };
  try {
    body = await request.json();
  } catch {
    return reply(request, { error: "The request could not be read." }, 400);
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
