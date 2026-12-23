"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatNumber, lbpToUsd, usdDigits } from "../../../lib/format";
import { useAvailableMonths } from "../../../lib/hooks/use-available-months";
import type { ManagerListScope } from "../../../lib/types/manager-lists";

/**
 * What the three manager lists (Bills, Payments, Loss and monitors) share: the
 * month and region kept in the address, loading, and how an amount is shown.
 */

/** Rows shown before "Show all": a month has several hundred bills. */
export const FIRST_ROWS = 100;

/** "2026-11" -> "November 2026". A month key is a plain calendar month, so it is formatted as UTC. */
export function monthLabel(monthKey: string): string {
  const [year, month] = monthKey.split("-").map(Number);
  if (!year || !month) return monthKey;
  return new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(year, month - 1, 1))
  );
}

/** "2026-11-18" -> "18 Nov 2026". */
export function dayLabel(dayKey: string): string {
  const [year, month, day] = dayKey.split("-").map(Number);
  if (!year || !month || !day) return dayKey;
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC"
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

export function plural(count: number, one: string, many: string): string {
  return `${formatNumber(count)} ${count === 1 ? one : many}`;
}

/** Does this row match what was typed in the search box (a name or a customer number)? */
export function matchesSearch(search: string, ...fields: string[]): boolean {
  const wanted = search.trim().toLowerCase();
  return wanted === "" || fields.some((field) => field.toLowerCase().includes(wanted));
}

/** The filters of a list live in the address, so a list can be opened already filtered, and reloaded. */
export function useListParams() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const set = useCallback(
    (changes: Record<string, string | null>) => {
      const next = new URLSearchParams(searchParams.toString());
      for (const [key, value] of Object.entries(changes)) {
        if (value === null || value === "") next.delete(key);
        else next.set(key, value);
      }
      const query = next.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams]
  );

  return {
    /** Null until a month is chosen: the server then picks the newest month with bills. */
    month: searchParams.get("month"),
    region: searchParams.get("region") ?? "all",
    get: (key: string) => searchParams.get(key),
    set
  };
}

/** The month and region of a list, as the part of an address after "?". */
export function scopeQuery(month: string | null, region: string, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams(extra);
  if (month) query.set("month", month);
  if (region !== "all") query.set("region", region);
  return query.toString();
}

/** Loads one list. Only the answer to the latest request is shown. */
export function useList<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  useEffect(() => {
    const request = ++requestRef.current;
    setLoading(true);
    fetch(url, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Unexpected status ${response.status}`);
        const payload = (await response.json()) as T;
        if (request !== requestRef.current) return;
        setData(payload);
        setError(null);
      })
      .catch(() => {
        if (request !== requestRef.current) return;
        setError("The list could not be loaded. Check the connection and try again.");
      })
      .finally(() => {
        if (request === requestRef.current) setLoading(false);
      });
  }, [url]);

  return { data, loading, error };
}

/**
 * A link can point at one block of a page ("#loss-free"). The block only exists
 * once the page has its data, so the browser cannot scroll to it on its own.
 */
export function useScrollToHash(ready: boolean) {
  useEffect(() => {
    if (!ready) return;
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView();
  }, [ready]);
}

/** The first rows of a long list, and whether "Show all" is still to be pressed. */
export function useFirstRows<Row>(rows: Row[], resetKey: string) {
  const [all, setAll] = useState(false);
  useEffect(() => setAll(false), [resetKey]);
  const shown = useMemo(() => (all ? rows : rows.slice(0, FIRST_ROWS)), [all, rows]);
  return { shown, hidden: rows.length - shown.length, showAll: () => setAll(true) };
}

/** An LBP amount: dollars first, at the station's dollar rate, then the exact LBP under it. */
export function Money({ lbp, rate }: { lbp: number; rate: number }) {
  return (
    <span className="list-money">
      <span>{usdDigits(lbpToUsd(lbp, rate))} USD</span>
      <span className="list-lbp">{formatNumber(lbp)} LBP</span>
    </span>
  );
}

type ListBarProps = {
  idPrefix: string;
  scope: ManagerListScope | null;
  month: string | null;
  region: string;
  loading: boolean;
  onChange: (changes: Record<string, string | null>) => void;
  /** Filters of this list only, after Month and Region. */
  children?: ReactNode;
};

/** Back to the manager home, then Month, Region and the list's own filters. */
export function ListBar({ idPrefix, scope, month, region, loading, onChange, children }: ListBarProps) {
  const availableMonths = useAvailableMonths();
  const shownMonth = month ?? scope?.monthKey ?? "";
  const monthOptions = useMemo(() => {
    const months = new Set(availableMonths);
    if (shownMonth) months.add(shownMonth);
    return Array.from(months).sort().reverse();
  }, [availableMonths, shownMonth]);

  return (
    <>
      <Link href={`/manager/dashboard?${scopeQuery(shownMonth || null, region)}`} className="back-link">
        &larr; The month at a glance
      </Link>
      <div className="card glance-bar">
        <div className="filters-grid filters-grid-pro list-filters">
          <label htmlFor={`${idPrefix}-month`}>
            Month
            <select
              id={`${idPrefix}-month`}
              value={shownMonth}
              onChange={(event) => onChange({ month: event.target.value })}
            >
              {monthOptions.map((option) => (
                <option key={option} value={option}>
                  {monthLabel(option)}
                </option>
              ))}
            </select>
          </label>
          <label htmlFor={`${idPrefix}-region`}>
            Region
            <select
              id={`${idPrefix}-region`}
              value={region}
              onChange={(event) =>
                onChange({ region: event.target.value === "all" ? null : event.target.value })
              }
            >
              <option value="all">All regions</option>
              {(scope?.regions ?? []).map((option) => (
                <option key={option.code} value={option.code}>
                  {option.name}
                </option>
              ))}
            </select>
          </label>
          {children}
        </div>
        <div className="glance-bar-side">
          <span className="muted" role="status">
            {loading
              ? "Loading..."
              : scope
                ? `1 USD = ${formatNumber(scope.dollarRate, { maxDecimals: 2 })} LBP`
                : ""}
          </span>
        </div>
      </div>
    </>
  );
}

/** "Show all 754" under a list cut to its first rows. */
export function ShowAll({
  hidden,
  total,
  onShowAll
}: {
  hidden: number;
  total: number;
  onShowAll: () => void;
}) {
  if (hidden <= 0) return null;
  return (
    <p className="list-more">
      <span className="muted">
        The first {formatNumber(total - hidden)} of {formatNumber(total)} are shown.
      </span>
      <button type="button" onClick={onShowAll}>
        Show all {formatNumber(total)}
      </button>
    </p>
  );
}
