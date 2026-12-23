import type { TodayEnergy, TodayRegionRef } from "./today";

/**
 * The three lists behind the numbers of the manager home: Bills, Payments,
 * Loss and monitors. Read-only; every amount is in LBP exactly as posted.
 */

/** What every list is limited to. */
export type ManagerListScope = {
  /** The month the list is for. */
  monthKey: string;
  /** "all", or the code of the one region the list is limited to. */
  region: string;
  regions: TodayRegionRef[];
  /** LBP for 1 USD: the station's dollar rate, for showing amounts in dollars. */
  dollarRate: number;
};

export type ManagerBillRow = {
  id: string;
  /** Opens the customer's page, where a bill or a payment is corrected. */
  customerId: string;
  customerNumber: string;
  customerName: string;
  regionName: string;
  monthKey: string;
  kwh: number;
  billed: number;
  paid: number;
  remaining: number;
};

export type ManagerBillsList = ManagerListScope & {
  /** "month": the bills of the month. "older": bills of earlier months not fully paid. */
  view: "month" | "older";
  rows: ManagerBillRow[];
};

export type ManagerPaymentRow = {
  id: string;
  /** The day the money came in, "YYYY-MM-DD"; null when it was not recorded. */
  receivedDayKey: string | null;
  customerId: string;
  customerNumber: string;
  customerName: string;
  regionName: string;
  amount: number;
  method: string | null;
  /** A link that opens the receipt picture, when there is one. */
  receiptUrl: string | null;
  /** By how much the payments on this bill go over what the bill counts as paid; 0 when they do not. */
  overBill: number;
};

/** How the list adds up to "Collected" on the manager home. */
export type ManagerPaymentsCheck = {
  /** Sum of the payments listed. */
  received: number;
  /** What the bills of the month count as paid: "Collected" on the manager home. */
  collectedOnBills: number;
  /** Bills whose payments add up to more than the bill counts as paid. */
  overBills: { count: number; amount: number };
  /** Bills counted as paid, in part or in full, for more than their payments add up to. */
  paidWithoutPayment: { count: number; amount: number };
};

export type ManagerPaymentsList = ManagerListScope & {
  rows: ManagerPaymentRow[];
  check: ManagerPaymentsCheck;
};

export type ManagerFreeCustomerRow = {
  customerNumber: string;
  customerName: string;
  regionName: string;
  kwh: number;
};

export type ManagerLossList = ManagerListScope & {
  /** Same figures, from the same code, as the manager home and /today. */
  energy: TodayEnergy;
  /** Free customers with energy that month, largest first. Monitor meters are not in it. */
  freeCustomers: ManagerFreeCustomerRow[];
  /** The month's kWh price; null when it is not set. */
  kwhPrice: number | null;
};
