/**
 * The manager's check of a month's readings before the bills are posted
 * (GET /api/billing/batches/[batchId]/check). Built in lib/billing/readings-check.ts.
 */

/** Why a reading is worth a look. */
export type ReadingFlag =
  /** A paying customer who usually consumes, and consumed nothing this month. */
  | "no_consumption"
  /** Far more than the customer's usual. */
  | "far_above"
  /** Far less than the customer's usual. */
  | "far_below"
  /** The employee asks to change a fixed monthly amount. */
  | "amount_change"
  /** The manager sent this line back earlier; the employee has answered. */
  | "sent_back"
  /** The bill cannot be made: something is missing on the customer. */
  | "not_ready";

export type CheckBatchStatus = "draft" | "pending_review" | "changes_requested" | "approved_posted";

export type CheckAmountChange = {
  current: number;
  proposed: number;
  note: string;
  decision: "approved" | "rejected" | null;
};

export type CheckRow = {
  itemId: string;
  customerNumber: string;
  customerName: string;
  /** metered, both, amp-only or fixed-monthly. */
  billingType: string;
  /** Has a meter that is read every month (metered, both). */
  hasMeter: boolean;
  isFree: boolean;
  isMonitor: boolean;
  previousCounter: number;
  newCounter: number;
  kwh: number;
  /** Null when the customer had no bill last month. */
  lastMonthKwh: number | null;
  lastMonthAmount: number | null;
  /** The middle value of the customer's last months. Null without any earlier bill. */
  usualKwh: number | null;
  /** The bill this line gives, in LBP. Null while it cannot be calculated. */
  amount: number | null;
  /** Address of the meter photo, or "" when there is none. */
  photo: string;
  flags: ReadingFlag[];
  /** What is missing on the customer when the bill cannot be made. */
  notReady: string | null;
  amountChange: CheckAmountChange | null;
  /** The note the manager wrote when sending this line back. */
  sentBackNote: string | null;
  /** What the employee changed since. */
  employeeChange: string | null;
};

export type CheckTotals = {
  /** Bills with an amount (free customers and monitor meters get a bill of 0). */
  bills: number;
  /** kWh of paying customers. */
  kwh: number;
  /** LBP. Null while the bills cannot be calculated (no kWh price for the month). */
  amount: number | null;
};

export type ReadingsCheck = {
  batch: {
    id: string;
    monthKey: string;
    regionCode: string;
    regionName: string;
    status: CheckBatchStatus;
    submittedAt: string | null;
    submittedBy: string | null;
    reviewedAt: string | null;
    managerNote: string | null;
  };
  /** The rules a reading is checked against, so the page can explain them. */
  rules: { usualMonths: number; farTimes: number; farMinKwh: number };
  /** LBP for one kWh this month. Null when it is not set yet. */
  kwhPrice: number | null;
  /** The station's dollar rate (LBP for 1 USD), for display. */
  dollarRate: number;
  lines: number;
  flagged: number;
  /** Lines that stop the posting: an amount change not decided, a bill that cannot be made. */
  blocking: number;
  totals: CheckTotals;
  /** The same region, one month earlier. Null when it has no bills. */
  lastMonth: (CheckTotals & { monthKey: string; amount: number }) | null;
  /** Every line of the month, the ones to look at first. Empty when only the summary was asked. */
  rows: CheckRow[];
};
