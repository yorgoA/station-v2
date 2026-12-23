import type {
  TodayAlert,
  TodayAlertKind,
  TodayBills,
  TodayEnergy,
  TodayLateLargeBills,
  TodayRegionRef
} from "./today";

/** Shape of GET /api/manager/month, shared by the route and the manager home. */

export type ManagerAlertKind = TodayAlertKind | "generator-missing" | "rate-missing" | "monitor-high";

export type ManagerAlert = Omit<TodayAlert, "kind"> & { kind: ManagerAlertKind };

/** The generator reading of one region for the month shown, or null when not entered yet. */
export type ManagerGeneratorReading = TodayRegionRef & {
  generatorKwh: number | null;
  enteredAt: string | null;
};

/** A collector amount the employee changed before confirming it. */
export type ManagerCorrectedCollection = {
  id: string;
  customerName: string;
  customerNumber: string;
  monthKey: string;
  collectedAmount: number;
  currency: string;
  reason: string;
  correctedAt: string | null;
};

export type ManagerMonthSummary = {
  generatedAt: string;
  /** The station's current calendar day, "YYYY-MM-DD". */
  todayKey: string;
  /** The month the figures are for. */
  monthKey: string;
  /** Newest month with posted bills: the month /today shows. */
  latestBillMonthKey: string | null;
  /** "all", or the code of the one region the figures are limited to. */
  region: string;
  regions: TodayRegionRef[];
  /** Same figures, from the same code, as /today for that month. */
  bills: TodayBills;
  energy: TodayEnergy;
  /** One line per region shown, for the boxes where the generator kWh is typed. */
  generator: ManagerGeneratorReading[];
  /** LBP for 1 USD: the station's dollar rate, for showing amounts in dollars. */
  dollarRate: number;
  /** What is saved for the month; null when nothing is (usdRate is the printed bill's own rate). */
  prices: { kwhPrice: number | null; usdRate: number | null };
  /** The alerts of /today, then the ones only the manager can act on. */
  alerts: ManagerAlert[];
  lateLargeBills: TodayLateLargeBills;
  /** The collections behind the "collector amounts corrected" alert. */
  correctedCollections: ManagerCorrectedCollection[];
};
