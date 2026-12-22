/** Shape of GET /api/today, shared by the route and the /today page. */

export type TodayRegionRef = { code: string; name: string };

export type TodayCash = {
  /** LBP recorded in the app during the station's current calendar day. */
  todayTotal: number;
  todayCount: number;
  yesterdayTotal: number;
  byRegion: Array<TodayRegionRef & { total: number }>;
  /** Oldest day first, today last. */
  lastSevenDays: Array<{ dayKey: string; total: number }>;
  /** Collections a collector logged that the employee has not confirmed yet. */
  waitingWithCollector: {
    count: number;
    lbp: number;
    usd: number;
    oldestDayKey: string | null;
  };
};

export type TodayBillsRegion = TodayRegionRef & {
  billed: number;
  collected: number;
  remaining: number;
  /** Bills with an amount to pay; free customers' zero bills are left out. */
  billCount: number;
  paidCount: number;
};

export type TodayBills = {
  /** Newest month that has posted bills, or null before the first posting. */
  monthKey: string | null;
  billed: number;
  collected: number;
  remaining: number;
  billCount: number;
  paidCount: number;
  byRegion: TodayBillsRegion[];
  /** Still owed on bills from months before `monthKey`. */
  olderUnpaid: { amount: number; customerCount: number };
};

export type TodayEnergy = {
  monthKey: string | null;
  payingKwh: number;
  freeKwh: number;
  /** Null until every region with bills that month has its generator reading. */
  generatorKwh: number | null;
  lossPercent: number | null;
  /** Names of the regions whose generator reading is still missing. */
  generatorMissingFor: string[];
};

export type TodayAlert = {
  level: "warning" | "info";
  title: string;
  detail?: string;
};

export type TodaySummary = {
  generatedAt: string;
  /** The station's current calendar day, "YYYY-MM-DD". */
  todayKey: string;
  cash: TodayCash;
  bills: TodayBills;
  energy: TodayEnergy;
  alerts: TodayAlert[];
};

export type TodayResponse = TodaySummary & { viewerRole: "owner" | "manager" };
