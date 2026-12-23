import { readDollarRate } from "../../../../lib/settings/dollar-rate-store";
import { NextResponse } from "next/server";
import { serverError } from "../../../../lib/api/server-error";
import { createSupabaseAdminClient } from "../../../../lib/supabase/server-admin";
import { requireRole } from "../../../../lib/auth/require-role";

export async function GET() {
  try {
    const auth = await requireRole(["manager"]);
    if ("response" in auth) return auth.response;

    const supabase = createSupabaseAdminClient();

    const [
      { data: tiers, error: tiersError },
      { data: tariffs, error: tariffsError },
      { data: settings, error: settingsError }
    ] = await Promise.all([
      supabase.from("ampere_price_tiers").select("amp, price").order("amp", { ascending: true }),
      supabase
        .from("monthly_kwh_tariffs")
        .select("month_key, kwh_price, usd_rate, entered_at")
        .order("month_key", { ascending: false }),
      supabase.from("billing_settings").select("rounding_enabled, rounding_step").maybeSingle()
    ]);

    if (tiersError) return NextResponse.json({ error: tiersError.message }, { status: 500 });
    if (tariffsError) return NextResponse.json({ error: tariffsError.message }, { status: 500 });
    if (settingsError) return NextResponse.json({ error: settingsError.message }, { status: 500 });

    return NextResponse.json({
      dollarRate: (await readDollarRate(supabase)).rate,
      rounding: {
        enabled: Boolean(settings?.rounding_enabled),
        step: settings?.rounding_step != null ? Number(settings.rounding_step) : 1000
      },
      ampereTiers: (tiers ?? []).map((row) => ({ amp: row.amp, price: Number(row.price) })),
      monthlyTariffs: (tariffs ?? []).map((row) => ({
        monthKey: row.month_key,
        kwhPrice: Number(row.kwh_price),
        usdRate: row.usd_rate != null ? Number(row.usd_rate) : null,
        enteredAt: row.entered_at
      }))
    });
  } catch (error) {
    return serverError(error);
  }
}
