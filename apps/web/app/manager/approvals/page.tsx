"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { AppShell } from "../../_components/app-shell";
import { managerNavItems } from "../../_components/role-nav";
import { formatNumber, formatUsd, lbpToUsd } from "../../../lib/format";
import { STATION_TIME_ZONE } from "../../../lib/today/station-day";
import type { CheckBatchStatus, ReadingsCheck } from "../../../lib/types/readings-check";
import { ShowAll, monthLabel, plural, useFirstRows } from "../_lists/list-kit";

/**
 * The months of readings the employee sent: the ones waiting for the manager's
 * check first, then the ones back with the employee, then the posted ones.
 */

type Batch = {
  id: string;
  monthKey: string;
  regionCode: string;
  status: CheckBatchStatus;
  submittedAt?: string | null;
  managerNote?: string | null;
};

const REGION_LABELS: Record<string, string> = { mrah: "Mrah", printania: "Printania" };

const regionLabel = (code: string) => REGION_LABELS[code] ?? code;

function whenLabel(iso: string | null | undefined): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: STATION_TIME_ZONE
  }).format(new Date(iso));
}

/** What the check found, in one line. Empty until it has loaded. */
function summaryLine(summary: ReadingsCheck | undefined): string {
  if (!summary) return "";
  const look =
    summary.flagged === 0
      ? "nothing unusual"
      : `${formatNumber(summary.flagged)} of ${plural(summary.lines, "line", "lines")} to look at`;
  const total =
    summary.totals.amount === null
      ? "the price of one kWh is not set yet"
      : `bills for ${formatUsd(lbpToUsd(summary.totals.amount, summary.dollarRate))}`;
  return ` · ${look} · ${total}`;
}

export default function ManagerApprovalsPage() {
  const [batches, setBatches] = useState<Batch[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [summaries, setSummaries] = useState<Record<string, ReadingsCheck>>({});

  useEffect(() => {
    let cancelled = false;
    fetch("/api/billing/batches", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Unexpected status ${response.status}`);
        const payload = (await response.json()) as { batches?: Batch[] };
        if (!cancelled) setBatches(payload.batches ?? []);
      })
      .catch(() => {
        if (!cancelled) setError("The approvals could not be loaded. Check the connection and try again.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const byNewestMonth = (a: Batch, b: Batch) =>
    b.monthKey.localeCompare(a.monthKey) || a.regionCode.localeCompare(b.regionCode);
  const waiting = useMemo(
    () => (batches ?? []).filter((batch) => batch.status === "pending_review").sort(byNewestMonth),
    [batches]
  );
  const withEmployee = useMemo(
    () => (batches ?? []).filter((batch) => batch.status === "changes_requested").sort(byNewestMonth),
    [batches]
  );
  const posted = useMemo(
    () => (batches ?? []).filter((batch) => batch.status === "approved_posted").sort(byNewestMonth),
    [batches]
  );
  const { shown: shownPosted, hidden, showAll } = useFirstRows(posted, "posted");

  // For each month waiting: how many lines to look at, and the total of its bills.
  useEffect(() => {
    let cancelled = false;
    for (const batch of waiting) {
      fetch(`/api/billing/batches/${batch.id}/check?summary=1`, { cache: "no-store" })
        .then(async (response) => (response.ok ? ((await response.json()) as ReadingsCheck) : null))
        .then((summary) => {
          if (summary && !cancelled) setSummaries((current) => ({ ...current, [batch.id]: summary }));
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [waiting]);

  return (
    <AppShell
      title="Approvals"
      subtitle="Check a month's readings, then post its bills"
      navItems={managerNavItems}
      appName="Station V2 - Manager"
      activeHref="/manager/approvals"
    >
      <Link href="/manager/approvals/history" className="back-link">
        Approvals history &rarr;
      </Link>

      {error ? (
        <div className="card row-needs-change" role="alert">
          {error}
        </div>
      ) : null}
      {!batches && !error ? <div className="card">Loading...</div> : null}

      {batches ? (
        <>
          <section className="glance-section">
            <h3 className="glance-heading">
              Waiting for you <span>{waiting.length}</span>
            </h3>
            {waiting.length === 0 ? (
              <div className="card">
                <p className="muted glance-quiet">No readings are waiting for your check.</p>
              </div>
            ) : (
              waiting.map((batch) => (
                <div className="card check-queue" key={batch.id}>
                  <div>
                    <p className="check-title">
                      {monthLabel(batch.monthKey)} — {regionLabel(batch.regionCode)}
                    </p>
                    <p className="muted check-text">
                      Sent{batch.submittedAt ? ` on ${whenLabel(batch.submittedAt)}` : ""}
                      {summaryLine(summaries[batch.id])}
                    </p>
                  </div>
                  <Link href={`/manager/approvals/${batch.id}`} className="action-link-btn">
                    Check and post
                  </Link>
                </div>
              ))
            )}
          </section>

          {withEmployee.length > 0 ? (
            <section className="glance-section">
              <h3 className="glance-heading">
                Back with the employee <span>{withEmployee.length}</span>
              </h3>
              {withEmployee.map((batch) => (
                <div className="card check-queue" key={batch.id}>
                  <div>
                    <p className="check-title">
                      {monthLabel(batch.monthKey)} — {regionLabel(batch.regionCode)}
                    </p>
                    <p className="muted check-text">
                      You sent lines back. The readings return here once the employee has corrected them.
                    </p>
                  </div>
                  <Link href={`/manager/approvals/${batch.id}`}>See what was sent back</Link>
                </div>
              ))}
            </section>
          ) : null}

          <section className="glance-section">
            <h3 className="glance-heading">
              Posted <span>{posted.length}</span>
            </h3>
            <div className="card">
              {posted.length === 0 ? (
                <p className="muted glance-quiet">No bills were posted from here yet.</p>
              ) : (
                <div className="list-table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Bills of</th>
                        <th>Region</th>
                        <th aria-label="Open" />
                      </tr>
                    </thead>
                    <tbody>
                      {shownPosted.map((batch) => (
                        <tr key={batch.id}>
                          <td>{monthLabel(batch.monthKey)}</td>
                          <td>{regionLabel(batch.regionCode)}</td>
                          <td className="num">
                            <Link href={`/manager/bills?month=${batch.monthKey}&region=${batch.regionCode}`}>
                              See the bills
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <ShowAll hidden={hidden} total={posted.length} onShowAll={showAll} />
            </div>
          </section>
        </>
      ) : null}
    </AppShell>
  );
}
