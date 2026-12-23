import { NextResponse } from "next/server";
import { serverError } from "../../../../../../lib/api/server-error";
import { requireRole } from "../../../../../../lib/auth/require-role";
import { buildCustomerAccount } from "../../../../../../lib/manager/customer-account";
import { createSupabaseAdminClient } from "../../../../../../lib/supabase/server-admin";

// Live figures for one signed-in person: never prerendered, never cached.
export const dynamic = "force-dynamic";

type Context = { params: { customerId: string } };

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One customer's bills, payments and corrections, for the manager's customer page. Manager only, read-only. */
export async function GET(_request: Request, context: Context) {
  try {
    const auth = await requireRole(["manager"]);
    if ("response" in auth) return auth.response;

    const account = ID.test(context.params.customerId)
      ? await buildCustomerAccount(createSupabaseAdminClient(), context.params.customerId)
      : null;
    if (!account) return NextResponse.json({ error: "This customer was not found." }, { status: 404 });
    return NextResponse.json(account, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return serverError(error);
  }
}
