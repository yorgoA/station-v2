/**
 * Generator kWh, typed once a month per region by the manager. It is saved in
 * the database (generator_monthly_readings) through /api/reports/generator-readings,
 * so every device and /today read the same value.
 *
 * Browser-side helpers only: no server imports.
 */

/** Saves the reading; throws with a message fit to show when it is refused. */
export async function saveGeneratorKwh(
  monthKey: string,
  regionCode: string,
  generatorKwh: number
): Promise<void> {
  const response = await fetch("/api/reports/generator-readings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ monthKey, regionCode, generatorKwh })
  });
  if (response.ok) return;
  const body = (await response.json().catch(() => ({}))) as { error?: string };
  throw new Error(body.error ?? "The generator kWh could not be saved.");
}

/** Every saved reading of one region: month key -> kWh. */
export async function fetchGeneratorReadings(regionCode: string): Promise<Record<string, number>> {
  const response = await fetch(`/api/reports/generator-readings?region=${encodeURIComponent(regionCode)}`, {
    cache: "no-store"
  });
  if (!response.ok) throw new Error("The generator readings could not be loaded.");
  const body = (await response.json()) as { readings?: Array<{ monthKey: string; generatorKwh: number }> };
  return Object.fromEntries((body.readings ?? []).map((row) => [row.monthKey, Number(row.generatorKwh)]));
}

// ---- values typed before they were saved in the database --------------------
//
// The two "Actual vs Reported" pages used to keep the generator kWh in the
// browser that typed it. Those values are never sent on their own: they are
// only offered back in the box, on that same browser, until the manager saves
// them. The Mrah page keyed its entries "<month>|<region filter>", the
// Printania page "<month>".

const LEGACY_MRAH_KEY = "station_v2_loss_mrah_manual_inputs";
const LEGACY_PRINTANIA_KEY = "station_v2_loss_printania_manual_inputs";

type LegacyStore = Record<string, { generatedKwh?: number } | undefined>;

function readLegacyStore(storageKey: string): LegacyStore {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(storageKey) ?? "{}") as LegacyStore;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** Where a region's value for a month may have been kept, most likely place first. */
function legacyPlaces(regionCode: string, monthKey: string): Array<{ storageKey: string; entryKey: string }> {
  if (regionCode === "printania") {
    return [
      { storageKey: LEGACY_PRINTANIA_KEY, entryKey: monthKey },
      { storageKey: LEGACY_MRAH_KEY, entryKey: `${monthKey}|printania` }
    ];
  }
  if (regionCode === "mrah") {
    return [
      { storageKey: LEGACY_MRAH_KEY, entryKey: `${monthKey}|mrah` },
      { storageKey: LEGACY_MRAH_KEY, entryKey: `${monthKey}|all` }
    ];
  }
  return [];
}

/** The kWh this browser still holds for that region and month, if any. */
export function readLegacyGeneratorKwh(regionCode: string, monthKey: string): number | null {
  if (typeof window === "undefined") return null;
  for (const { storageKey, entryKey } of legacyPlaces(regionCode, monthKey)) {
    const kwh = Number(readLegacyStore(storageKey)[entryKey]?.generatedKwh);
    if (Number.isFinite(kwh) && kwh > 0) return kwh;
  }
  return null;
}

/** Forgets the browser's copy once the value is in the database. */
export function clearLegacyGeneratorKwh(regionCode: string, monthKey: string): void {
  if (typeof window === "undefined") return;
  for (const { storageKey, entryKey } of legacyPlaces(regionCode, monthKey)) {
    const store = readLegacyStore(storageKey);
    if (!(entryKey in store)) continue;
    delete store[entryKey];
    try {
      if (Object.keys(store).length === 0) window.localStorage.removeItem(storageKey);
      else window.localStorage.setItem(storageKey, JSON.stringify(store));
    } catch {
      // A browser that refuses storage has nothing to forget.
    }
  }
}
