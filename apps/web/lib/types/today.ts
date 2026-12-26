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

/** The energy of one region for the month. */
export type TodayEnergyRegion = {
  code: string;
  name: string;
  payingKwh: number;
  freeKwh: number;
  /** Null until this region's generator reading is saved. */
  generatorKwh: number | null;
  lossPercent: number | null;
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
  /** The same figures, one line per region shown. */
  byRegion: TodayEnergyRegion[];
};

/** A customer with at least one large bill still unpaid after its due day. */
export type TodayLateBillCustomer = {
  customerNumber: string;
  customerName: string;
  regionName: string;
  /** Still owed on this customer's late large bills, in LBP. */
  remaining: number;
  /** The same in dollars, at the station's dollar rate. */
  remainingUsd: number;
  billCount: number;
  /** Month of the oldest of those bills. */
  oldestMonthKey: string;
  /** Days since the oldest of those bills became late. */
  daysLate: number;
};

export type TodayLateLargeBills = {
  /**
   * A bill is "large" above this many dollars, at the station's dollar rate.
   * The bar is not the same everywhere: one line per station shown.
   */
  thresholds: Array<TodayRegionRef & { thresholdUsd: number }>;
  /** A bill is late once this day of the month has passed after its posting. */
  dueDay: number;
  /** Largest amount first. */
  customers: TodayLateBillCustomer[];
  remaining: number;
  remainingUsd: number;
};

/** What an alert is about, so a page that can act on it knows where to send the person. */
export type TodayAlertKind =
  | "large-bills"
  | "approval-waiting"
  | "price-missing"
  | "sent-back"
  | "readings-not-sent"
  | "collector-waiting"
  | "collector-corrected";

export type TodayAlert = {
  level: "warning" | "info";
  kind: TodayAlertKind;
  title: string;
  detail?: string;
};

export type TodaySummary = {
  generatedAt: string;
  /** The station's current calendar day, "YYYY-MM-DD". */
  todayKey: string;
  /** LBP for 1 USD: the station's dollar rate, for showing amounts in dollars. */
  dollarRate: number;
  /** "all", or the code of the one station every figure is limited to. */
  region: string;
  /** The stations the page can be limited to. */
  regions: TodayRegionRef[];
  cash: TodayCash;
  bills: TodayBills;
  lateLargeBills: TodayLateLargeBills;
  energy: TodayEnergy;
  alerts: TodayAlert[];
};

export type TodayResponse = TodaySummary & { viewerRole: "owner" | "manager" };
