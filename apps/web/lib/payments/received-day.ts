import { dayKeyInZone } from "../today/station-day";

/**
 * The day the money of a payment really came in, "YYYY-MM-DD".
 *
 * payments.payment_date is not that day: it is the 7th of the month of the
 * bill the payment pays. The real day is received_on. Payments loaded from the
 * old system have no received_on: the loader wrote the old system's date at
 * the start of their notes ("Paid on 2026-11-18"), or "Paid on an unknown
 * date" when the old system did not have one. Their created_at is the day of
 * the loading, so it is never used for them.
 *
 * Null means the day is not known.
 */
export type PaymentDayFields = {
  received_on: string | null;
  notes: string | null;
  created_at: string;
};

const OLD_SYSTEM_DAY = /^Paid on ([0-9]{4}-[0-9]{2}-[0-9]{2})/;
const OLD_SYSTEM_NO_DAY = /^Paid on an unknown date/;

export function receivedDayKey(payment: PaymentDayFields): string | null {
  if (payment.received_on) return payment.received_on.slice(0, 10);
  const notes = payment.notes ?? "";
  const fromOldSystem = OLD_SYSTEM_DAY.exec(notes);
  if (fromOldSystem) return fromOldSystem[1];
  if (OLD_SYSTEM_NO_DAY.test(notes)) return null;
  return dayKeyInZone(new Date(payment.created_at));
}
