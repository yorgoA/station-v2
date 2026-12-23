function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function monthKeyFromDate(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

/**
 * Day of the month a billing month opens for meter-reading entry. A month's
 * reading walk starts a few days before month-end, so month M opens on the 27th
 * of M and -- under the rolling rule (apps/web/lib/billing/entry-window.ts) --
 * stays open until the 27th of M+1, i.e. through the 26th of the next month.
 * Single source of truth: entry-window.ts imports this rather than re-hardcoding
 * "27".
 */
export const ENTRY_UNLOCK_DAY = 27;

/**
 * The billing month an employee is expected to be entering readings for right
 * now: the current calendar month once its 27th has passed, otherwise the month
 * before it (whose entry window stays open through the 26th of this month).
 * Used as the default month on the billing-entry screen so an employee opening
 * it on, say, Sept 3rd lands on August -- the month whose readings are actually
 * due -- instead of a still-locked September.
 */
export function activeEntryMonthKey(now: Date = new Date()): string {
  const ref =
    now.getDate() >= ENTRY_UNLOCK_DAY
      ? new Date(now.getFullYear(), now.getMonth(), 1)
      : new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return monthKeyFromDate(ref);
}

export const CURRENT_MONTH_KEY = monthKeyFromDate(new Date());
export const ACTIVE_ENTRY_MONTH_KEY = activeEntryMonthKey();
