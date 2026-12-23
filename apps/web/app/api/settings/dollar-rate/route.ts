import { NextResponse } from "next/server";
import { serverError } from "../../../../lib/api/server-error";
import { requireRole } from "../../../../lib/auth/require-role";
import { isValidDollarRate, MAX_DOLLAR_RATE, MIN_DOLLAR_RATE } from "../../../../lib/settings/dollar-rate";
import {
  DollarRateNotInstalledError,
  readDollarRate,
  saveDollarRate
} from "../../../../lib/settings/dollar-rate-store";
import { createSupabaseAdminClient } from "../../../../lib/supabase/server-admin";
import { formatNumber } from "../../../../lib/format";

export const dynamic = "force-dynamic";

/** The station's dollar rate, for showing amounts in dollars. Manager and employee only. */
export async function GET() {
  try {
    const auth = await requireRole(["manager", "employee"]);
    if ("response" in auth) return auth.response;
    return NextResponse.json(await readDollarRate(createSupabaseAdminClient()));
  } catch (error) {
    return serverError(error);
  }
}

export async function PUT(request: Request) {
  try {
    const auth = await requireRole(["manager", "employee"]);
    if ("response" in auth) return auth.response;

    const body = ((await request.json().catch(() => null)) ?? {}) as { rate?: unknown };
    if (!isValidDollarRate(body.rate)) {
      return NextResponse.json(
        {
          error: `Enter how many LBP make 1 USD, between ${formatNumber(MIN_DOLLAR_RATE)} and ${formatNumber(MAX_DOLLAR_RATE)}.`
        },
        { status: 400 }
      );
    }

    try {
      const saved = await saveDollarRate(createSupabaseAdminClient(), body.rate, auth.actor.appUserId);
      return NextResponse.json({ ok: true, ...saved });
    } catch (error) {
      if (error instanceof DollarRateNotInstalledError) {
        return NextResponse.json({ error: error.message }, { status: 503 });
      }
      throw error;
    }
  } catch (error) {
    return serverError(error);
  }
}
