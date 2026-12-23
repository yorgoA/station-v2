"use client";

import Link from "next/link";
import { Suspense, useMemo, useState } from "react";
import { AppShell } from "../../_components/app-shell";
import { managerNavItems } from "../../_components/role-nav";
import { formatNumber, formatUsd, lbpToUsd } from "../../../lib/format";
import type { ManagerBillsList } from "../../../lib/types/manager-lists";
import {
  ListBar,
  Money,
  ShowAll,
  matchesSearch,
  monthLabel,
  plural,
  scopeQuery,
  useFirstRows,
  useList,
  useListParams
} from "../_lists/list-kit";

/**
 * The bills behind the money numbers of the manager home. Opened by tapping
 * Billed, Still unpaid or Unpaid from earlier months; the same bills, so the
 * totals here are the numbers that were tapped.
 */

type Show = "all" | "unpaid" | "paid" | "older";
const SHOWS: Show[] = ["all", "unpaid", "paid", "older"];

function BillsContent() {
  const params = useListParams();
  const asked = params.get("show") as Show | null;
  const show: Show = asked && SHOWS.includes(asked) ? asked : "all";
  const [search, setSearch] = useState("");

  const url = `/api/manager/bills?${scopeQuery(params.month, params.region, show === "older" ? { view: "older" } : {})}`;
  const { data, loading, error } = useList<ManagerBillsList>(url);
  // While another view loads, the rows still on screen belong to the previous one.
  const current = data && data.view === (show === "older" ? "older" : "month") ? data : null;

  const rows = useMemo(() => {
    if (!current) return [];
    const wanted = current.rows.filter((row) => {
      if (show === "unpaid" && row.remaining <= 0) return false;
      if (show === "paid" && row.remaining > 0) return false;
      return matchesSearch(search, row.customerName, row.customerNumber);
    });
    // What is owed first when looking at what is unpaid, the largest bills first otherwise.
    const byUnpaid = show === "unpaid" || show === "older";
    return wanted.sort(
      (a, b) =>
        (byUnpaid ? b.remaining - a.remaining : b.billed - a.billed) ||
        a.customerName.localeCompare(b.customerName) ||
        a.monthKey.localeCompare(b.monthKey)
    );
  }, [current, show, search]);

  const totals = useMemo(
    () => ({
      billed: rows.reduce((sum, row) => sum + row.billed, 0),
      paid: rows.reduce((sum, row) => sum + row.paid, 0),
      remaining: rows.reduce((sum, row) => sum + row.remaining, 0),
      customers: new Set(rows.map((row) => row.customerNumber)).size
    }),
    [rows]
  );
  const { shown, hidden, showAll } = useFirstRows(rows, `${url}|${show}|${search}`);
  const rate = current?.dollarRate ?? 0;
  const label = current ? monthLabel(current.monthKey) : "";
  const usd = (lbp: number) => formatUsd(lbpToUsd(lbp, rate));

  return (
    <AppShell
      title="Bills"
      subtitle={
        !current
          ? "The bills behind the numbers"
          : show === "older"
            ? `Bills from before ${label} that are not fully paid`
            : `The bills of ${label}`
      }
      navItems={managerNavItems}
      appName="Station V2 - Manager"
      activeHref="/manager/dashboard"
    >
      <ListBar
        idPrefix="bills"
        scope={data}
        month={params.month}
        region={params.region}
        loading={loading}
        onChange={params.set}
      >
        <label htmlFor="bills-show">
          Show
          <select
            id="bills-show"
            value={show}
            onChange={(event) =>
              params.set({ show: event.target.value === "all" ? null : event.target.value })
            }
          >
            <option value="all">All bills of the month</option>
            <option value="unpaid">Not fully paid</option>
            <option value="paid">Fully paid</option>
            <option value="older">Unpaid from earlier months</option>
          </select>
        </label>
        <label htmlFor="bills-search">
          Customer
          <input
            id="bills-search"
            type="search"
            placeholder="Name or number"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
      </ListBar>

      {error ? (
        <div className="card row-needs-change" role="alert">
          {error}
        </div>
      ) : null}

      {current ? (
        <div className={loading ? "card glance-body is-loading" : "card glance-body"}>
          <p className="list-summary">
            <strong>{plural(rows.length, "bill", "bills")}</strong>
            {show === "older" ? ` of ${plural(totals.customers, "customer", "customers")}` : ""}
            {show === "older" ? null : <> · billed {usd(totals.billed)}</>}
            {show === "paid" ? null : (
              <>
                {" "}
                · still unpaid <strong>{usd(totals.remaining)}</strong>
              </>
            )}
          </p>
          {rows.length === 0 ? (
            <p className="muted glance-quiet">
              {search.trim()
                ? "No bill matches this customer."
                : show === "older"
                  ? "No older bill is unpaid."
                  : show === "unpaid"
                    ? "Every bill is fully paid."
                    : show === "paid"
                      ? "No bill is fully paid yet."
                      : `No bills are posted for ${label} yet.`}
            </p>
          ) : (
            <div className="list-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th className="list-wide">Region</th>
                    {show === "older" ? <th>Month</th> : null}
                    <th className="num list-wide">kWh</th>
                    <th className="num">Billed</th>
                    <th className="num list-wide">Paid</th>
                    <th className="num">Still unpaid</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((row) => (
                    <tr key={row.id}>
                      <td>
                        {row.customerId ? (
                          <Link href={`/manager/customers/${row.customerId}`}>{row.customerName}</Link>
                        ) : (
                          row.customerName
                        )}{" "}
                        <span className="muted">{row.customerNumber}</span>
                      </td>
                      <td className="list-wide">{row.regionName}</td>
                      {show === "older" ? <td>{monthLabel(row.monthKey)}</td> : null}
                      <td className="num list-wide">{formatNumber(row.kwh, { maxDecimals: 1 })}</td>
                      <td className="num">
                        <Money lbp={row.billed} rate={rate} />
                      </td>
                      <td className="num list-wide">
                        {row.paid > 0 ? (
                          <Money lbp={row.paid} rate={rate} />
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td className="num">
                        {row.remaining > 0 ? (
                          <Money lbp={row.remaining} rate={rate} />
                        ) : (
                          <span className="muted">Paid</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <ShowAll hidden={hidden} total={rows.length} onShowAll={showAll} />
        </div>
      ) : null}
    </AppShell>
  );
}

export default function ManagerBillsPage() {
  return (
    <Suspense fallback={<div className="card">Loading...</div>}>
      <BillsContent />
    </Suspense>
  );
}
