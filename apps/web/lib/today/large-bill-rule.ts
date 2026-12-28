import { formatNumber } from "../format";
import type { TodayLateLargeBills } from "../types/today";

type Thresholds = TodayLateLargeBills["thresholds"];

function list(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The one bar every station shown shares, or null when they do not share one. */
export function singleLargeBillBar(thresholds: Thresholds): number | null {
  const bars = new Set(thresholds.map((station) => station.thresholdUsd));
  return bars.size === 1 ? thresholds[0].thresholdUsd : null;
}

/**
 * What makes a bill large, in words: "above 50 USD" when one bar applies, or
 * "above 500 USD in Printania and above 50 USD in Mrah Ghanem and Mar Chaaya".
 */
export function largeBillBars(thresholds: Thresholds): string {
  const single = singleLargeBillBar(thresholds);
  if (single !== null) return `above ${formatNumber(single)} USD`;

  const stationsByBar = new Map<number, string[]>();
  for (const station of thresholds) {
    stationsByBar.set(station.thresholdUsd, [
      ...(stationsByBar.get(station.thresholdUsd) ?? []),
      station.name
    ]);
  }
  return Array.from(stationsByBar)
    .sort(([a], [b]) => b - a)
    .map(([bar, names]) => `above ${formatNumber(bar)} USD in ${list(names)}`)
    .join(" and ");
}

/** "a bill above 50 USD" when one bar applies, "a large bill" when the bar depends on the station. */
export function aLargeBill(thresholds: Thresholds): string {
  const single = singleLargeBillBar(thresholds);
  return single === null ? "a large bill" : `a bill above ${formatNumber(single)} USD`;
}
