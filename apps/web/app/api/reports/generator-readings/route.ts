import { NextResponse } from "next/server";
import { serverError } from "../../../../lib/api/server-error";
import { createSupabaseAdminClient } from "../../../../lib/supabase/server-admin";
import { requireRole } from "../../../../lib/auth/require-role";

type PutBody = {
  monthKey?: string;
  regionCode?: string;
  generatorKwh?: number;
};

// Live values for one signed-in person: never prerendered, never cached.
export const dynamic = "force-dynamic";

const MONTH_KEY_PATTERN = /^[0-9]{4}-(0[1-9]|1[0-2])$/;

/**
 * Generator kWh per month and region, kept in generator_monthly_readings.
 * GET ?region=<code>&month=YYYY-MM -> { reading }   (that month, or null)
 * GET ?region=<code>               -> { readings }  (every saved month of the region)
 */
export async function GET(request: Request) {
  try {
    const auth = await requireRole(["manager"]);
    if ("response" in auth) return auth.response;

    const { searchParams } = new URL(request.url);
    const monthKey = searchParams.get("month");
    const regionCode = searchParams.get("region");
    if (!regionCode || (monthKey !== null && !MONTH_KEY_PATTERN.test(monthKey))) {
      return NextResponse.json(
        { error: "region is required, and month must look like 2026-11." },
        { status: 400 }
      );
    }

    const supabase = createSupabaseAdminClient();
    const { data: region, error: regionError } = await supabase
      .from("regions")
      .select("id")
      .eq("code", regionCode)
      .maybeSingle();
    if (regionError) return NextResponse.json({ error: regionError.message }, { status: 500 });

    if (monthKey === null) {
      if (!region) return NextResponse.json({ readings: [] });
      const { data, error } = await supabase
        .from("generator_monthly_readings")
        .select("month_key, generator_kwh, entered_at")
        .eq("region_id", region.id)
        .order("month_key");
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json(
        {
          readings: (data ?? []).map((row) => ({
            monthKey: row.month_key,
            generatorKwh: Number(row.generator_kwh),
            enteredAt: row.entered_at
          }))
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (!region) return NextResponse.json({ reading: null });
    const { data, error } = await supabase
      .from("generator_monthly_readings")
      .select("generator_kwh, entered_at")
      .eq("month_key", monthKey)
      .eq("region_id", region.id)
      .maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    return NextResponse.json(
      { reading: data ? { generatorKwh: Number(data.generator_kwh), enteredAt: data.entered_at } : null },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return serverError(error);
  }
}

export async function PUT(request: Request) {
  try {
    const auth = await requireRole(["manager"]);
    if ("response" in auth) return auth.response;

    const body = (await request.json()) as PutBody;
    if (!body.monthKey || !MONTH_KEY_PATTERN.test(body.monthKey) || !body.regionCode) {
      return NextResponse.json(
        { error: "monthKey (like 2026-11) and regionCode are required." },
        { status: 400 }
      );
    }
    if (!Number.isFinite(body.generatorKwh) || Number(body.generatorKwh) <= 0) {
      return NextResponse.json({ error: "The generator kWh must be greater than 0." }, { status: 400 });
    }

    const supabase = createSupabaseAdminClient();
    const { data: region, error: regionError } = await supabase
      .from("regions")
      .select("id")
      .eq("code", body.regionCode)
      .maybeSingle();
    if (regionError) return NextResponse.json({ error: regionError.message }, { status: 500 });
    if (!region) return NextResponse.json({ error: "Region not found." }, { status: 400 });

    const { error } = await supabase.from("generator_monthly_readings").upsert(
      {
        month_key: body.monthKey,
        region_id: region.id,
        generator_kwh: body.generatorKwh,
        entered_by_user_id: auth.actor.appUserId,
        entered_at: new Date().toISOString()
      },
      { onConflict: "month_key,region_id" }
    );
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    return NextResponse.json({ ok: true });
  } catch (error) {
    return serverError(error);
  }
}
