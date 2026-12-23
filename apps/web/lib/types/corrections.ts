/** What the manager sees of one customer's bills and payments, and what can be corrected. */

export type AccountBill = {
  id: string;
  monthKey: string;
  previousCounter: number;
  newCounter: number;
  kwh: number;
  amount: number;
  paid: number;
  remaining: number;
  /** Made by a posting in this app. False: loaded from the old system. */
  madeHere: boolean;
  /** The customer's most recent bill: the only one whose reading can be corrected. */
  isLatest: boolean;
  /** The customer's first bill: the only one whose counter before can be corrected. */
  isFirst: boolean;
  /** The meter photo sent with the reading, when there is one. */
  photo: string;
  /** What payments recorded in this app put on this bill: "paid" cannot be set under it. */
  recordedHere: number;
};

export type AccountPaymentLine = { monthKey: string | null; amount: number; advance: boolean };

export type AccountPayment = {
  /** One line of the payment: enough to name it when correcting. */
  id: string;
  /** The day the money came in, when it is known. */
  dayKey: string | null;
  amount: number;
  /** Where the money went: one line per bill, plus what is kept as an advance. */
  lines: AccountPaymentLine[];
  receiptUrl: string | null;
  /** app: recorded here, can be corrected. old: loaded from the old system. credit: made by a correction. */
  source: "app" | "old" | "credit";
};

export type ReadingState = {
  previousCounter: number;
  newCounter: number;
  kwh: number;
  subtotal: number;
  discount: number;
  amount: number;
  paid: number;
  remaining: number;
  /** After only: what had been paid above the corrected bill. */
  paidTooMuch?: number;
  movedToOtherBills?: number;
  keptAsAdvance?: number;
};

export type PaymentState = { amount: number; lines: AccountPaymentLine[]; keptAsAdvance?: number };

export type PaidState = { amount: number; paid: number; remaining: number };

type CorrectionBase = {
  id: string;
  monthKey: string | null;
  reason: string;
  at: string;
  by: string | null;
};

export type AccountCorrection =
  | (CorrectionBase & { kind: "reading"; before: ReadingState; after: ReadingState })
  | (CorrectionBase & { kind: "payment"; before: PaymentState; after: PaymentState })
  | (CorrectionBase & { kind: "paid_amount"; before: PaidState; after: PaidState });

/** The details of a customer whose changes are kept (migration 019). */
export type DetailField =
  | "fullName"
  | "customerNumber"
  | "phone"
  | "boxNumber"
  | "building"
  | "status"
  | "billingType"
  | "subscribedAmpere"
  | "fixedMonthlyAmount"
  | "startingCounter"
  | "discountValue"
  | "discountPercent"
  | "linkedCustomers";

export type DetailValue = string | number | null;
export type DetailChange = { field: DetailField; before: DetailValue; after: DetailValue };

/** One save that changed a customer's details. */
export type AccountDetailChange = {
  id: string;
  at: string;
  by: string | null;
  changes: DetailChange[];
};

export type CustomerAccount = {
  customer: { id: string; customerNumber: string; fullName: string };
  dollarRate: number;
  /** False until the database update that brings corrections is installed (migration 018). */
  correctionsInstalled: boolean;
  bills: AccountBill[];
  payments: AccountPayment[];
  corrections: AccountCorrection[];
  /** Changes to the customer's details, latest first. Empty until migration 019 is installed. */
  detailChanges: AccountDetailChange[];
};

/** The answer to a reading preview or correction. */
export type ReadingCorrectionResult =
  { changed: false } | { changed: true; monthKey: string; before: ReadingState; after: ReadingState };

export type CorrectionRequest =
  | {
      kind: "reading";
      billId: string;
      newCounter: number;
      /** Only on a customer's first bill. */
      previousCounter?: number;
      reason?: string;
      /** Work the corrected bill out and write nothing. */
      preview?: boolean;
    }
  | { kind: "payment"; paymentId: string; amount: number; reason: string }
  | { kind: "paid_amount"; billId: string; paid: number; reason: string };
