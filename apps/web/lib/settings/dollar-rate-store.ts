import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_DOLLAR_RATE, type DollarRate } from "./dollar-rate";

/** The columns come with migration 016; before it the database does not know them. */
function isMissingColumn(error: { code?: string; message?: string }): boolean {
  return error.code === "42703" || error.code === "PGRST204";
}

export class DollarRateNotInstalledError extends Error {
  constructor() {
    super(
      "Changing the dollar rate needs a database update that is not installed yet (migration 016). Nothing was changed."
    );
  }
}

/** The saved rate, or the starting one when none was saved yet. */
export async function readDollarRate(supabase: SupabaseClient): Promise<DollarRate> {
  const { data, error } = await supabase
    .from("billing_settings")
    .select("dollar_rate, dollar_rate_updated_at")
    .maybeSingle();
  if (error) {
    if (isMissingColumn(error)) return { rate: DEFAULT_DOLLAR_RATE, updatedAt: null };
    throw new Error(`Reading the dollar rate failed: ${error.message}`);
  }
  const rate = Number(data?.dollar_rate);
  return {
    rate: Number.isFinite(rate) && rate > 0 ? rate : DEFAULT_DOLLAR_RATE,
    updatedAt: (data?.dollar_rate_updated_at as string | null | undefined) ?? null
  };
}

export async function saveDollarRate(
  supabase: SupabaseClient,
  rate: number,
  appUserId: string | null
): Promise<DollarRate> {
  const updatedAt = new Date().toISOString();
  const { error } = await supabase.from("billing_settings").upsert(
    {
      id: true,
      dollar_rate: rate,
      dollar_rate_updated_by_user_id: appUserId,
      dollar_rate_updated_at: updatedAt
    },
    { onConflict: "id" }
  );
  if (error) {
    if (isMissingColumn(error)) throw new DollarRateNotInstalledError();
    throw new Error(`Saving the dollar rate failed: ${error.message}`);
  }
  return { rate, updatedAt };
}
