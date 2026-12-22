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

/** A customer with at least one large bill still unpaid after its due day. */
export type TodayLateBillCustomer = {
  customerNumber: string;
  customerName: string;
  regionName: string;
  /** Still owed on this customer's late large bills, in LBP. */
  remaining: number;
  /** The same in dollars, each bill at its own month's rate. */
  remainingUsd: number;
  billCount: number;
  /** Month of the oldest of those bills. */
  oldestMonthKey: string;
  /** Days since the oldest of those bills became late. */
  daysLate: number;
};

export type TodayLateLargeBills = {
  /** A bill is "large" above this many dollars. */
  thresholdUsd: number;
  /** A bill is late once this day of the month has passed after its posting. */
  dueDay: number;
  /** False when bills exist but no dollar rate is saved, so none can be measured. */
  checked: boolean;
  /** Largest amount first. */
  customers: TodayLateBillCustomer[];
  remaining: number;
  remainingUsd: number;
};

/** What an alert is about, so a page that can act on it knows where to send the person. */
export type TodayAlertKind =
  | "large-bills"
  | "large-bills-unchecked"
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
  cash: TodayCash;
  bills: TodayBills;
  lateLargeBills: TodayLateLargeBills;
  energy: TodayEnergy;
  alerts: TodayAlert[];
};

export type TodayResponse = TodaySummary & { viewerRole: "owner" | "manager" };
