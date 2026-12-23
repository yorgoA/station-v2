"use client";

import Link from "next/link";
import { Suspense, useMemo, useState } from "react";
import { AppShell } from "../../_components/app-shell";
import { managerNavItems } from "../../_components/role-nav";
import { formatUsd, lbpToUsd } from "../../../lib/format";
import type { ManagerPaymentsList } from "../../../lib/types/manager-lists";
import {
  ListBar,
  Money,
  ShowAll,
  dayLabel,
  matchesSearch,
  monthLabel,
  plural,
  scopeQuery,
  useFirstRows,
  useList,
  useListParams
} from "../_lists/list-kit";

/**
 * The payments behind "Collected" on the manager home: every payment made on
 * the bills of the month. When the payments do not add up to what the bills
 * count as paid, the page says by how much and why.
 */

type Show = "all" | "over";

function PaymentsContent() {
  const params = useListParams();
  const show: Show = params.get("show") === "over" ? "over" : "all";
  const [search, setSearch] = useState("");

  const url = `/api/manager/payments?${scopeQuery(params.month, params.region)}`;
  const { data, loading, error } = useList<ManagerPaymentsList>(url);

  const rows = useMemo(() => {
    if (!data) return [];
    return (
      data.rows
        .filter((row) => (show === "over" ? row.overBill > 0 : true))
        .filter((row) => matchesSearch(search, row.customerName, row.customerNumber))
        // Looking for errors: the largest amount above its bill first. Otherwise
        // newest first; a payment whose day was not recorded goes last.
        .sort(
          (a, b) =>
            (show === "over" ? b.overBill - a.overBill : 0) ||
            (b.receivedDayKey ?? "").localeCompare(a.receivedDayKey ?? "") ||
            b.amount - a.amount ||
            a.customerName.localeCompare(b.customerName)
        )
    );
  }, [data, show, search]);

  const received = useMemo(() => rows.reduce((sum, row) => sum + row.amount, 0), [rows]);
  const { shown, hidden, showAll } = useFirstRows(rows, `${url}|${show}|${search}`);
  const rate = data?.dollarRate ?? 0;
  const label = data ? monthLabel(data.monthKey) : "";
  const usd = (lbp: number) => formatUsd(lbpToUsd(lbp, rate));
  const check = data?.check;
  const differs = Boolean(check && (check.overBills.count > 0 || check.paidWithoutPayment.count > 0));

  return (
    <AppShell
      title="Payments"
      subtitle={data ? `Paid on the bills of ${label}` : "The payments behind the numbers"}
      navItems={managerNavItems}
      appName="Station V2 - Manager"
      activeHref="/manager/dashboard"
    >
      <ListBar
        idPrefix="payments"
        scope={data}
        month={params.month}
        region={params.region}
        loading={loading}
        onChange={params.set}
      >
        <label htmlFor="payments-show">
          Show
          <select
            id="payments-show"
            value={show}
            onChange={(event) =>
              params.set({ show: event.target.value === "all" ? null : event.target.value })
            }
          >
            <option value="all">All payments</option>
            <option value="over">More than the bill</option>
          </select>
        </label>
        <label htmlFor="payments-search">
          Customer
          <input
            id="payments-search"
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

      {data && check ? (
        <div className={loading ? "card glance-body is-loading" : "card glance-body"}>
          <p className="list-summary">
            <strong>{plural(rows.length, "payment", "payments")}</strong> · received{" "}
            <strong>{usd(received)}</strong>
          </p>

          {differs ? (
            <div className="list-note">
              <p>
                The bills of {label} count <strong>{usd(check.collectedOnBills)}</strong> as paid: the
                &quot;Collected&quot; number. The payments add up to {usd(check.received)}.
              </p>
              <ul>
                {check.overBills.count > 0 ? (
                  <li>
                    {plural(check.overBills.count, "bill has", "bills have")} payments above what the bill
                    counts: {usd(check.overBills.amount)} more.{" "}
                    {show === "over" ? null : (
                      <button type="button" className="link-btn" onClick={() => params.set({ show: "over" })}>
                        Show them
                      </button>
                    )}
                  </li>
                ) : null}
                {check.paidWithoutPayment.count > 0 ? (
                  <li>
                    {plural(check.paidWithoutPayment.count, "bill is", "bills are")} counted as paid with no
                    payment kept for it: {usd(check.paidWithoutPayment.amount)}.
                  </li>
                ) : null}
              </ul>
            </div>
          ) : null}

          {rows.length === 0 ? (
            <p className="muted glance-quiet">
              {search.trim()
                ? "No payment matches this customer."
                : show === "over"
                  ? "No payment is above its bill."
                  : `No payment is recorded on the bills of ${label} yet.`}
            </p>
          ) : (
            <div className="list-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Received</th>
                    <th>Customer</th>
                    <th className="list-wide">Region</th>
                    <th className="num">Amount</th>
                    <th className="list-wide">Paid by</th>
                    <th>Receipt</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((row) => (
                    <tr key={row.id} className={row.overBill > 0 ? "row-needs-change" : undefined}>
                      <td>
                        {row.receivedDayKey ? (
                          dayLabel(row.receivedDayKey)
                        ) : (
                          <span className="muted">Day not recorded</span>
                        )}
                      </td>
                      <td>
                        {row.customerId ? (
                          <Link href={`/manager/customers/${row.customerId}`}>{row.customerName}</Link>
                        ) : (
                          row.customerName
                        )}{" "}
                        <span className="muted">{row.customerNumber}</span>
                      </td>
                      <td className="list-wide">{row.regionName}</td>
                      <td className="num">
                        <Money lbp={row.amount} rate={rate} />
                        {row.overBill > 0 ? (
                          <span className="list-flag">{usd(row.overBill)} above the bill</span>
                        ) : null}
                      </td>
                      <td className="list-wide">{row.method ?? <span className="muted">—</span>}</td>
                      <td>
                        {row.receiptUrl ? (
                          <a href={row.receiptUrl} target="_blank" rel="noreferrer">
                            Open
                          </a>
                        ) : (
                          <span className="muted">—</span>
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

export default function ManagerPaymentsPage() {
  return (
    <Suspense fallback={<div className="card">Loading...</div>}>
      <PaymentsContent />
    </Suspense>
  );
}
