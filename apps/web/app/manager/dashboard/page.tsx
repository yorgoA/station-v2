"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppShell } from "../../_components/app-shell";
import { managerNavItems } from "../../_components/role-nav";
import { DollarRate } from "../../_components/dollar-rate";
import { formatNumber, formatUsd, lbpToUsd, percentOf, usdDigits } from "../../../lib/format";
import { useAvailableMonths } from "../../../lib/hooks/use-available-months";
import { STATION_TIME_ZONE } from "../../../lib/today/station-day";
import type { ManagerAlert, ManagerMonthSummary } from "../../../lib/types/manager-month";
import { monthLabel, plural, scopeQuery, useScrollToHash } from "../_lists/list-kit";
import { GeneratorEntry } from "./generator-entry";

/**
 * The manager home: the chosen month at a glance. Four money numbers, four
 * energy numbers and a short list of what needs attention. Monitor meters are
 * shown in their own block and never added to a customer total. The numbers
 * come from /api/manager/month, which reads them with the same code as /today.
 * Tapping a number opens the list behind it: Bills, Payments, Loss and monitors.
 */

type MonitorRow = { id: string; fullName: string; monitorKwh: number; monitorOverBudget: boolean };

const MONTH_KEY_PATTERN = /^[0-9]{4}-(0[1-9]|1[0-2])$/;

function Tile({
  label,
  value,
  unit,
  lbp,
  sub,
  tone,
  list
}: {
  label: string;
  /** Null when there is nothing to show yet. */
  value: string | null;
  unit?: string;
  /** For money shown in dollars: the exact LBP amount, written under it. */
  lbp?: number | null;
  sub?: ReactNode;
  tone: "money" | "energy";
  /** The list behind the number: the whole tile then opens it. */
  list?: { href: string; label: string } | null;
}) {
  const className = `card glance-tile is-${tone}${value === null ? " is-empty" : ""}`;
  const body = (
    <>
      <p className="glance-tile-label">{label}</p>
      <p className="glance-tile-value">
        {value ?? "—"}
        {value !== null && unit ? <span className="glance-unit">{unit}</span> : null}
      </p>
      {value !== null && lbp != null ? <p className="glance-tile-lbp">{formatNumber(lbp)} LBP</p> : null}
      {sub ? <p className="glance-tile-sub">{sub}</p> : null}
      {list ? <p className="glance-tile-open">{list.label} &rarr;</p> : null}
    </>
  );
  return list ? (
    <Link href={list.href} className={`${className} is-link`}>
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
  );
}

/** Where the manager goes to deal with an alert, when there is somewhere to go. */
function alertAction(alert: ManagerAlert): { href: string; label: string } | null {
  switch (alert.kind) {
    case "approval-waiting":
      return { href: "/manager/approvals", label: "Open approvals" };
    case "price-missing":
      return { href: "/manager/settings/pricing", label: "Set the price" };
    case "rate-missing":
      return { href: "/manager/settings/pricing", label: "Set the rate" };
    case "generator-missing":
      return { href: "#glance-generator", label: "Enter it" };
    case "monitor-high":
      return { href: "/manager/monitors", label: "Open monitors" };
    default:
      return null;
  }
}

function DashboardContent() {
  const availableMonths = useAvailableMonths();
  // Coming back from a list, the address carries the month and region that were shown.
  const searchParams = useSearchParams();
  /** Null until the first answer: the server then picks the newest month with bills. */
  const [monthKey, setMonthKey] = useState<string | null>(() => {
    const asked = searchParams.get("month");
    return asked && MONTH_KEY_PATTERN.test(asked) ? asked : null;
  });
  const [region, setRegion] = useState(() => searchParams.get("region") ?? "all");
  const [data, setData] = useState<ManagerMonthSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Undefined while loading, null when the list could not be read. */
  const [monitorRows, setMonitorRows] = useState<MonitorRow[] | null | undefined>(undefined);
  /** Only the answer to the latest request is shown. */
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const request = ++requestRef.current;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (monthKey) params.set("month", monthKey);
      if (region !== "all") params.set("region", region);
      const response = await fetch(`/api/manager/month?${params.toString()}`, { cache: "no-store" });
      if (!response.ok) throw new Error(`Unexpected status ${response.status}`);
      const summary = (await response.json()) as ManagerMonthSummary;
      if (request !== requestRef.current) return;
      setData(summary);
      setLoadError(null);
    } catch {
      if (request !== requestRef.current) return;
      setLoadError("The figures could not be loaded. Check the connection and try again.");
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, [monthKey, region]);

  useEffect(() => {
    load();
  }, [load]);

  // Monitor meters come from the same list as the Monitors page, so both agree.
  const shownMonthKey = data?.monthKey ?? null;
  const shownRegion = data?.region ?? null;
  const generatedAt = data?.generatedAt ?? null;
  useEffect(() => {
    if (!shownMonthKey || !shownRegion) return;
    let cancelled = false;
    fetch(`/api/customers?month=${shownMonthKey}&region=${shownRegion}&view=monitors`)
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to load monitors.");
        const payload = (await response.json()) as { customers?: MonitorRow[] };
        if (!cancelled) setMonitorRows(payload.customers ?? []);
      })
      .catch(() => {
        if (!cancelled) setMonitorRows(null);
      });
    return () => {
      cancelled = true;
    };
  }, [shownMonthKey, shownRegion, generatedAt]);

  const monthOptions = useMemo(() => {
    const months = new Set(availableMonths);
    if (data) months.add(data.monthKey);
    return Array.from(months).sort().reverse();
  }, [availableMonths, data]);

  const monitors = useMemo(() => {
    if (!monitorRows) return monitorRows;
    const high = monitorRows.filter((row) => row.monitorOverBudget);
    return {
      count: monitorRows.length,
      kwh: monitorRows.reduce((sum, row) => sum + (row.monitorKwh ?? 0), 0),
      high
    };
  }, [monitorRows]);

  const alerts = useMemo<ManagerAlert[]>(() => {
    if (!data) return [];
    if (!monitors || monitors.high.length === 0) return data.alerts;
    const named = monitors.high.slice(0, 2).map((row) => row.fullName);
    const others = monitors.high.length - named.length;
    const monitorAlert: ManagerAlert = {
      level: "warning",
      kind: "monitor-high",
      title: `${plural(monitors.high.length, "monitor meter reads", "monitor meters read")} more than the linked customers pay for`,
      detail: `${named.join(", ")}${others > 0 ? ` and ${others} more` : ""}.`
    };
    // Warnings first, as in the list the server sends.
    const firstNote = data.alerts.findIndex((alert) => alert.level !== "warning");
    const at = firstNote === -1 ? data.alerts.length : firstNote;
    return [...data.alerts.slice(0, at), monitorAlert, ...data.alerts.slice(at)];
  }, [data, monitors]);

  const warningCount = alerts.filter((alert) => alert.level === "warning").length;
  const label = data ? monthLabel(data.monthKey) : "";
  const bills = data?.bills;
  const energy = data?.energy;
  const late = data?.lateLargeBills;
  /** LBP into the dollar figure shown on a tile, at the station's dollar rate. */
  const usd = (lbp: number) => usdDigits(lbpToUsd(lbp, data?.dollarRate ?? 0));
  const hasBills = Boolean(bills && bills.billCount > 0);
  const hasEnergy = Boolean(energy && (hasBills || energy.payingKwh > 0 || energy.freeKwh > 0));
  const notBilledKwh =
    energy && energy.generatorKwh !== null ? Math.max(0, energy.generatorKwh - energy.payingKwh) : null;
  /** The address of a list, for the month and region shown. */
  const listHref = (page: "bills" | "payments" | "loss", extra: Record<string, string> = {}, anchor = "") =>
    `/manager/${page}?${scopeQuery(data?.monthKey ?? null, data?.region ?? "all", extra)}${anchor}`;
  // A link from a list can point at one block of this page, which only exists once loaded.
  useScrollToHash(Boolean(data));
  const updatedAt = data
    ? new Intl.DateTimeFormat("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: STATION_TIME_ZONE
      }).format(new Date(data.generatedAt))
    : null;

  return (
    <AppShell
      title="Manager Dashboard"
      subtitle="The month at a glance"
      navItems={managerNavItems}
      appName="Station V2 - Manager"
    >
      <div className="card glance-bar">
        <div className="filters-grid filters-grid-pro">
          <label htmlFor="manager-dashboard-month">
            Month
            <select
              id="manager-dashboard-month"
              value={monthKey ?? data?.monthKey ?? ""}
              onChange={(event) => setMonthKey(event.target.value)}
            >
              {monthOptions.map((month) => (
                <option key={month} value={month}>
                  {monthLabel(month)}
                </option>
              ))}
            </select>
          </label>
          <label htmlFor="manager-dashboard-region">
            Region
            <select
              id="manager-dashboard-region"
              value={region}
              onChange={(event) => setRegion(event.target.value)}
            >
              <option value="all">All regions</option>
              {(data?.regions ?? []).map((option) => (
                <option key={option.code} value={option.code}>
                  {option.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="glance-bar-side">
          {warningCount > 0 ? (
            <a href="#glance-attention" className="notify-chip">
              <span className="notify-dot" aria-hidden />
              {warningCount} to check
            </a>
          ) : null}
          <span className="muted" role="status">
            {loading ? "Loading..." : updatedAt ? `Updated ${updatedAt}` : ""}
          </span>
          <button type="button" onClick={load} disabled={loading}>
            Refresh
          </button>
          <Link href="/today" className="action-link-btn">
            Today&apos;s cash
          </Link>
        </div>
      </div>

      {loadError ? (
        <div className="card row-needs-change" role="alert">
          {loadError}
        </div>
      ) : null}

      {data && bills && energy && late ? (
        <div className={loading ? "glance-body is-loading" : "glance-body"}>
          <section className="glance-section" aria-labelledby="glance-money">
            <h3 id="glance-money" className="glance-heading">
              Money <span>{label}</span>
            </h3>
            {hasBills ? null : <p className="muted glance-quiet">No bills are posted for {label} yet.</p>}
            <DollarRate rate={data.dollarRate} canEdit onSaved={load} />
            <div className="glance-grid">
              <Tile
                tone="money"
                label="Billed"
                value={hasBills ? usd(bills.billed) : null}
                unit="USD"
                lbp={bills.billed}
                sub={hasBills ? plural(bills.billCount, "bill", "bills") : undefined}
                list={hasBills ? { href: listHref("bills"), label: "See the bills" } : null}
              />
              <Tile
                tone="money"
                label="Collected"
                value={hasBills ? usd(bills.collected) : null}
                unit="USD"
                lbp={bills.collected}
                sub={
                  hasBills
                    ? `${percentOf(bills.collected, bills.billed)}% of the month · ${plural(bills.paidCount, "bill", "bills")} fully paid`
                    : undefined
                }
                list={hasBills ? { href: listHref("payments"), label: "See the payments" } : null}
              />
              <Tile
                tone="money"
                label="Still unpaid"
                value={hasBills ? usd(bills.remaining) : null}
                unit="USD"
                lbp={bills.remaining}
                sub={
                  !hasBills
                    ? undefined
                    : bills.billCount === bills.paidCount
                      ? "Every bill is fully paid."
                      : `${plural(bills.billCount - bills.paidCount, "bill", "bills")} not fully paid`
                }
                list={
                  hasBills && bills.billCount > bills.paidCount
                    ? { href: listHref("bills", { show: "unpaid" }), label: "See who still owes" }
                    : null
                }
              />
              <Tile
                tone="money"
                label="Unpaid from earlier months"
                value={usd(bills.olderUnpaid.amount)}
                unit="USD"
                lbp={bills.olderUnpaid.amount}
                sub={
                  bills.olderUnpaid.customerCount === 0
                    ? "No older bill is unpaid."
                    : plural(bills.olderUnpaid.customerCount, "customer", "customers")
                }
                list={
                  bills.olderUnpaid.customerCount > 0
                    ? { href: listHref("bills", { show: "older" }), label: "See the older bills" }
                    : null
                }
              />
            </div>
          </section>

          <section className="glance-section" aria-labelledby="glance-energy">
            <h3 id="glance-energy" className="glance-heading">
              Energy <span>{label}</span>
            </h3>
            <div className="glance-grid">
              <Tile
                tone="energy"
                label="Generator produced"
                value={
                  energy.generatorKwh === null ? null : formatNumber(energy.generatorKwh, { maxDecimals: 1 })
                }
                unit="kWh"
                sub={
                  energy.generatorKwh !== null
                    ? undefined
                    : energy.generatorMissingFor.length > 0
                      ? `Not entered for ${energy.generatorMissingFor.join(" and ")}`
                      : "Not entered yet"
                }
                list={
                  energy.generatorKwh !== null ? { href: listHref("loss"), label: "See by generator" } : null
                }
              />
              <Tile
                tone="energy"
                label="Billed to paying customers"
                value={hasEnergy ? formatNumber(energy.payingKwh, { maxDecimals: 1 }) : null}
                unit="kWh"
                list={hasEnergy ? { href: listHref("loss"), label: "See by generator" } : null}
              />
              <Tile
                tone="energy"
                label="Given free"
                value={hasEnergy ? formatNumber(energy.freeKwh, { maxDecimals: 1 }) : null}
                unit="kWh"
                sub={hasEnergy ? "Free customers. Monitor meters are not in it." : undefined}
                list={
                  hasEnergy && energy.freeKwh > 0
                    ? { href: listHref("loss", {}, "#loss-free"), label: "See who got it" }
                    : null
                }
              />
              <Tile
                tone="energy"
                label="Loss"
                value={
                  energy.lossPercent === null ? null : formatNumber(energy.lossPercent, { maxDecimals: 1 })
                }
                unit="%"
                sub={
                  energy.lossPercent === null
                    ? "Shows once the generator kWh is saved"
                    : `${formatNumber(notBilledKwh, { maxDecimals: 1 })} kWh produced and not billed`
                }
                list={
                  energy.lossPercent !== null ? { href: listHref("loss"), label: "See by generator" } : null
                }
              />
            </div>
            <GeneratorEntry
              monthKey={data.monthKey}
              monthLabel={label}
              readings={data.generator}
              onSaved={load}
            />
          </section>

          <section className="card glance-attention" aria-labelledby="glance-attention">
            <h3 id="glance-attention" className="glance-card-title">
              Needs attention
            </h3>
            {alerts.length === 0 ? (
              <p className="muted glance-quiet">Nothing needs attention.</p>
            ) : (
              <ul className="glance-alerts">
                {alerts.map((alert) => {
                  const action = alertAction(alert);
                  return (
                    <li key={`${alert.kind}|${alert.title}`} className={`is-${alert.level}`}>
                      <span className="glance-dot" aria-hidden />
                      <div className="glance-alert-body">
                        <p className="glance-alert-title">{alert.title}</p>
                        {alert.detail ? <p className="muted">{alert.detail}</p> : null}
                        {alert.kind === "large-bills" && late.customers.length > 0 ? (
                          <details>
                            <summary>
                              See the {plural(late.customers.length, "customer", "customers")} ·{" "}
                              {formatUsd(late.remainingUsd)}
                            </summary>
                            <table>
                              <thead>
                                <tr>
                                  <th>Customer</th>
                                  <th>Region</th>
                                  <th className="num">Still unpaid</th>
                                  <th className="num">Late</th>
                                </tr>
                              </thead>
                              <tbody>
                                {late.customers.map((customer) => (
                                  <tr key={customer.customerNumber}>
                                    <td>
                                      {customer.customerName}{" "}
                                      <span className="muted">{customer.customerNumber}</span>
                                    </td>
                                    <td>{customer.regionName}</td>
                                    <td className="num">
                                      {formatUsd(customer.remainingUsd)}{" "}
                                      <span className="muted">{formatNumber(customer.remaining)} LBP</span>
                                    </td>
                                    <td className="num">{plural(customer.daysLate, "day", "days")}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </details>
                        ) : null}
                        {alert.kind === "collector-corrected" && data.correctedCollections.length > 0 ? (
                          <details>
                            <summary>See what was corrected</summary>
                            <table>
                              <thead>
                                <tr>
                                  <th>Customer</th>
                                  <th>Bill month</th>
                                  <th className="num">Amount kept</th>
                                  <th>Reason</th>
                                </tr>
                              </thead>
                              <tbody>
                                {data.correctedCollections.map((collection) => (
                                  <tr key={collection.id}>
                                    <td>
                                      {collection.customerName || "-"}{" "}
                                      <span className="muted">{collection.customerNumber}</span>
                                    </td>
                                    <td>{collection.monthKey ? monthLabel(collection.monthKey) : "-"}</td>
                                    <td className="num">
                                      {formatNumber(collection.collectedAmount, { maxDecimals: 2 })}{" "}
                                      {collection.currency}
                                    </td>
                                    <td>{collection.reason || "-"}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </details>
                        ) : null}
                      </div>
                      {action ? (
                        action.href.startsWith("#") ? (
                          <a href={action.href} className="action-link-btn glance-alert-action">
                            {action.label}
                          </a>
                        ) : (
                          <Link href={action.href} className="action-link-btn glance-alert-action">
                            {action.label}
                          </Link>
                        )
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="card glance-monitors" aria-labelledby="glance-monitors">
            <div>
              <h3 id="glance-monitors" className="glance-card-title">
                Monitor meters <span>{label}</span>
              </h3>
              <p className="muted">Kept apart: their kWh is never added to the numbers above.</p>
            </div>
            {monitors === undefined ? (
              <p className="muted">Loading...</p>
            ) : monitors === null ? (
              <p className="muted">Could not load the monitor meters.</p>
            ) : monitors.count === 0 ? (
              <p className="muted">No monitor meter here.</p>
            ) : (
              <dl>
                <div>
                  <dt>Meters</dt>
                  <dd>{formatNumber(monitors.count)}</dd>
                </div>
                <div>
                  <dt>Read on the monitors</dt>
                  <dd>{formatNumber(monitors.kwh, { maxDecimals: 1 })} kWh</dd>
                </div>
                <div className={monitors.high.length > 0 ? "is-warning" : undefined}>
                  <dt>Reading too high</dt>
                  <dd>{formatNumber(monitors.high.length)}</dd>
                </div>
              </dl>
            )}
            <Link href={listHref("loss", {}, "#loss-monitors")} className="action-link-btn">
              See the meters
            </Link>
          </section>
        </div>
      ) : loadError ? null : (
        <div className="card">
          <p className="muted" role="status" style={{ margin: 0 }}>
            Loading the month...
          </p>
        </div>
      )}
    </AppShell>
  );
}

export default function ManagerDashboardPage() {
  return (
    <Suspense fallback={<div className="card">Loading...</div>}>
      <DashboardContent />
    </Suspense>
  );
}
