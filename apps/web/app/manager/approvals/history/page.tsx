"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { AppShell } from "../../../_components/app-shell";
import { managerNavItems } from "../../../_components/role-nav";
import { useAvailableMonths } from "../../../../lib/hooks/use-available-months";
import { STATION_TIME_ZONE } from "../../../../lib/today/station-day";
import { monthLabel, plural } from "../../_lists/list-kit";

/**
 * Who sent, approved or sent back each month's bills, and when. Opened from
 * the Approvals page. Read-only.
 */

type HistoryEvent = {
  id: string;
  monthKey: string;
  region: string;
  fromStatus: string | null;
  toStatus: string;
  actorName: string;
  note: string;
  createdAt: string;
};

const STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  pending_review: "Waiting for approval",
  changes_requested: "Sent back for changes",
  approved_posted: "Approved and posted"
};

const REGION_LABELS: Record<string, string> = { mrah: "Mrah", printania: "Printania" };

function statusLabel(status: string | null): string {
  if (!status) return "-";
  return STATUS_LABELS[status] ?? status;
}

function whenLabel(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: STATION_TIME_ZONE
  }).format(new Date(iso));
}

function HistoryContent() {
  const searchParams = useSearchParams();
  const availableMonths = useAvailableMonths();
  const [month, setMonth] = useState(() => searchParams.get("month") ?? "all");
  const [region, setRegion] = useState(() => searchParams.get("region") ?? "all");
  const [events, setEvents] = useState<HistoryEvent[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(`/api/reports/audit?month=${encodeURIComponent(month)}&region=${encodeURIComponent(region)}`, {
      cache: "no-store"
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Unexpected status ${response.status}`);
        const payload = (await response.json()) as { events?: HistoryEvent[] };
        if (cancelled) return;
        setEvents(payload.events ?? []);
        setError(null);
      })
      .catch(() => {
        if (!cancelled) setError("The history could not be loaded. Check the connection and try again.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [month, region]);

  const monthOptions = useMemo(() => {
    const months = new Set(availableMonths);
    if (month !== "all") months.add(month);
    return Array.from(months).sort().reverse();
  }, [availableMonths, month]);

  return (
    <AppShell
      title="Approvals history"
      subtitle="Who sent, approved or sent back the bills"
      navItems={managerNavItems}
      appName="Station V2 - Manager"
      activeHref="/manager/approvals"
    >
      <Link href="/manager/approvals" className="back-link">
        &larr; Approvals
      </Link>
      <div className="card glance-bar">
        <div className="filters-grid filters-grid-pro">
          <label htmlFor="history-month">
            Month
            <select id="history-month" value={month} onChange={(event) => setMonth(event.target.value)}>
              <option value="all">All months</option>
              {monthOptions.map((option) => (
                <option key={option} value={option}>
                  {monthLabel(option)}
                </option>
              ))}
            </select>
          </label>
          <label htmlFor="history-region">
            Region
            <select id="history-region" value={region} onChange={(event) => setRegion(event.target.value)}>
              <option value="all">All regions</option>
              <option value="mrah">Mrah</option>
              <option value="printania">Printania</option>
            </select>
          </label>
        </div>
        <div className="glance-bar-side">
          <span className="muted" role="status">
            {loading ? "Loading..." : ""}
          </span>
        </div>
      </div>

      {error ? (
        <div className="card row-needs-change" role="alert">
          {error}
        </div>
      ) : null}

      {events ? (
        <div className={loading ? "card glance-body is-loading" : "card glance-body"}>
          <p className="list-summary">
            <strong>{plural(events.length, "step", "steps")}</strong>
          </p>
          {events.length === 0 ? (
            <p className="muted glance-quiet">
              Nothing is recorded here yet. Each time bills are sent for approval, approved or sent back, a
              line is added.
            </p>
          ) : (
            <div className="list-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Bills of</th>
                    <th>Region</th>
                    <th>From</th>
                    <th>To</th>
                    <th>By</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((event) => (
                    <tr key={event.id}>
                      <td>{whenLabel(event.createdAt)}</td>
                      <td>{event.monthKey ? monthLabel(event.monthKey) : "-"}</td>
                      <td>{REGION_LABELS[event.region] ?? event.region}</td>
                      <td>{statusLabel(event.fromStatus)}</td>
                      <td>{statusLabel(event.toStatus)}</td>
                      <td>{event.actorName}</td>
                      <td>{event.note || <span className="muted">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}
    </AppShell>
  );
}

export default function ManagerApprovalsHistoryPage() {
  return (
    <Suspense fallback={<div className="card">Loading...</div>}>
      <HistoryContent />
    </Suspense>
  );
}
