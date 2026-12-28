import Link from "next/link";
import { useState } from "react";
import { formatNumber, formatUsd, lbpToUsd, percentOf, usdDigits } from "../../lib/format";
import { aLargeBill, largeBillBars, singleLargeBillBar } from "../../lib/today/large-bill-rule";
import { STATION_TIME_ZONE } from "../../lib/today/station-day";
import type { TodayLateBillCustomer, TodayResponse } from "../../lib/types/today";

type TodayViewProps = {
  data: TodayResponse;
  /** "all", or the code of the station chosen. The figures follow once they are loaded. */
  station: string;
  onStation: (code: string) => void;
  refreshing: boolean;
  /** Set when the last refresh failed; the figures on screen are then the previous ones. */
  refreshError: string | null;
  onRefresh: () => void;
  onSignOut: () => void;
  /** The portal's list of apps, when this app is opened through the portal. */
  allAppsHref?: string | null;
};

/** A day key is a plain calendar date, so it is formatted as UTC to keep it on that date. */
function formatDayKey(dayKey: string, options: Intl.DateTimeFormatOptions): string {
  const [year, month, day] = dayKey.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(
    new Date(Date.UTC(year, month - 1, day))
  );
}

function monthName(monthKey: string): string {
  return formatDayKey(`${monthKey}-01`, { month: "long" });
}

/** "November", with the year only when it is not the current one. */
function monthLabel(monthKey: string, todayKey: string): string {
  return formatDayKey(`${monthKey}-01`, {
    month: "long",
    ...(monthKey.slice(0, 4) === todayKey.slice(0, 4) ? {} : { year: "numeric" })
  });
}

function plural(count: number, one: string, many: string): string {
  return `${formatNumber(count)} ${count === 1 ? one : many}`;
}

/** An LBP amount: dollars first, at the station's dollar rate, then the exact LBP under it. */
function Money({ value, rate, className }: { value: number; rate: number; className?: string }) {
  return (
    <span className={className ? `${className} today-money` : "today-money"}>
      <span>
        {usdDigits(lbpToUsd(value, rate))}
        <span className="today-unit">USD</span>
      </span>
      <span className="today-lbp">{formatNumber(value)} LBP</span>
    </span>
  );
}

function Kwh({ value }: { value: number }) {
  return (
    <span className="today-row-value">
      {formatNumber(value, { maxDecimals: 1 })}
      <span className="today-unit">kWh</span>
    </span>
  );
}

function RefreshIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M20 11a8 8 0 1 0-2.3 5.7" />
      <path d="M20 4v7h-7" />
    </svg>
  );
}

/** How many customers the list of large unpaid bills shows before "Show all". */
const LATE_SHOWN_FIRST = 3;

/** The customers with a large bill not paid, largest first: the first few, then all of them on request. */
function LateCustomers({
  customers,
  rate,
  todayKey
}: {
  customers: TodayLateBillCustomer[];
  rate: number;
  todayKey: string;
}) {
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? customers : customers.slice(0, LATE_SHOWN_FIRST);

  return (
    <>
      <ul className="today-late">
        {shown.map((customer) => (
          <li key={customer.customerNumber}>
            <div className="today-late-main">
              <span className="today-late-name">{customer.customerName}</span>
              <Money rate={rate} value={customer.remaining} className="today-row-value" />
            </div>
            <p className="today-sub">
              {customer.customerNumber} · {customer.regionName} ·{" "}
              {customer.billCount === 1
                ? `${monthLabel(customer.oldestMonthKey, todayKey)} bill`
                : `${formatNumber(customer.billCount)} bills since ${monthLabel(customer.oldestMonthKey, todayKey)}`}{" "}
              · {plural(customer.daysLate, "day", "days")} late
            </p>
          </li>
        ))}
      </ul>
      {customers.length > LATE_SHOWN_FIRST ? (
        <button
          type="button"
          className="today-more"
          aria-expanded={showAll}
          onClick={() => setShowAll((open) => !open)}
        >
          {showAll
            ? `Show the first ${LATE_SHOWN_FIRST} only`
            : `Show all ${formatNumber(customers.length)} customers`}
        </button>
      ) : null}
    </>
  );
}

export function TodayView({
  data,
  station,
  onStation,
  refreshing,
  refreshError,
  onRefresh,
  onSignOut,
  allAppsHref
}: TodayViewProps) {
  const { cash, bills, energy, alerts } = data;
  const late = data.lateLargeBills;
  const rate = data.dollarRate;
  /** The name of the one station the figures are limited to, or null when they are for all of them. */
  const oneStation = data.regions.find((region) => region.code === data.region)?.name ?? null;
  /** The station was just changed: the figures on screen are still the previous one's. */
  const switching = station !== data.region;
  const noMonthBills = bills.billCount === 0 && bills.billed === 0;
  const noEnergy = energy.payingKwh === 0 && energy.freeKwh === 0 && energy.generatorKwh === null;
  const updatedAt = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: STATION_TIME_ZONE
  }).format(new Date(data.generatedAt));
  const busiestDay = Math.max(...cash.lastSevenDays.map((day) => day.total), 0);
  const waiting = cash.waitingWithCollector;
  const collectedPercent = percentOf(bills.collected, bills.billed);

  return (
    <main className="today-page">
      {/* One way back at the top: the portal's list of apps, to open another app, as in the phone
          view of every app. Without the portal, a manager goes back to the dashboard. */}
      {allAppsHref ? (
        <a href={allAppsHref} className="back-link">
          &larr; All apps
        </a>
      ) : data.viewerRole === "manager" ? (
        <Link href="/manager/dashboard" className="back-link">
          &larr; Manager dashboard
        </Link>
      ) : null}

      <header className="today-header">
        <div>
          <h1>Today</h1>
          <p className="today-date">
            {formatDayKey(data.todayKey, { weekday: "long", day: "numeric", month: "long" })}
          </p>
        </div>
        <button
          type="button"
          className="today-refresh"
          onClick={onRefresh}
          disabled={refreshing}
          aria-label="Refresh the figures"
        >
          <span className={refreshing ? "today-spin" : undefined}>
            <RefreshIcon />
          </span>
        </button>
      </header>
      <p className="today-updated" role="status">
        {refreshError ? <span className="today-stale">{refreshError} </span> : null}
        Updated {updatedAt} · 1 USD = {formatNumber(rate, { maxDecimals: 2 })} LBP
      </p>

      {data.regions.length > 1 ? (
        <nav className="today-stations" aria-label="Station">
          {[{ code: "all", name: "All" }, ...data.regions].map((option) => (
            <button
              key={option.code}
              type="button"
              className={option.code === station ? "is-on" : undefined}
              aria-pressed={option.code === station}
              onClick={() => onStation(option.code)}
            >
              {option.name}
            </button>
          ))}
        </nav>
      ) : null}

      <div className={switching ? "today-body is-switching" : "today-body"} aria-busy={switching}>
        {late.customers.length > 0 ? (
          <a href="#today-late" className="today-banner">
            <span className="today-alert-dot" aria-hidden />
            <span>
              <strong>{plural(late.customers.length, "customer", "customers")}</strong> with{" "}
              {aLargeBill(late.thresholds)} not paid
            </span>
            <span className="today-banner-arrow" aria-hidden>
              &darr;
            </span>
          </a>
        ) : null}

        <section className="today-card" aria-labelledby="today-cash">
          <h2 id="today-cash" className="today-label">
            Collected today
          </h2>
          <p className="today-hero">
            <Money rate={rate} value={cash.todayTotal} />
          </p>
          <p className="today-sub">
            {cash.todayCount === 0
              ? "No payment recorded yet"
              : plural(cash.todayCount, "payment", "payments")}
            {" · "}yesterday {formatUsd(lbpToUsd(cash.yesterdayTotal, rate))}
          </p>

          {/* One station only: its line would repeat the total above. */}
          {cash.byRegion.length > 1 ? (
            <ul className="today-rows">
              {cash.byRegion.map((region) => (
                <li key={region.code}>
                  <span>{region.name}</span>
                  <Money rate={rate} value={region.total} className="today-row-value" />
                </li>
              ))}
            </ul>
          ) : null}

          {/* A week with no payment at all has nothing to compare: leave the chart out. */}
          {busiestDay > 0 ? (
            <div
              className="today-bars"
              role="img"
              aria-label={`Collected over the last 7 days: ${cash.lastSevenDays
                .map(
                  (day) =>
                    `${formatDayKey(day.dayKey, { weekday: "long" })} ${formatUsd(lbpToUsd(day.total, rate))}`
                )
                .join(", ")}`}
            >
              {cash.lastSevenDays.map((day) => (
                <div key={day.dayKey} className="today-bar-slot">
                  <div className="today-bar-track">
                    <div
                      className={`today-bar${day.dayKey === data.todayKey ? " is-today" : ""}`}
                      style={{
                        height: `${busiestDay > 0 ? Math.max(4, (day.total / busiestDay) * 100) : 4}%`
                      }}
                    />
                  </div>
                  <span>{formatDayKey(day.dayKey, { weekday: "short" })}</span>
                </div>
              ))}
            </div>
          ) : null}

          <div className="today-split">
            <h3 className="today-label">With the collector, not confirmed yet</h3>
            {waiting.count === 0 ? (
              <p className="today-sub">Nothing is waiting.</p>
            ) : (
              <>
                <p className="today-figure">
                  {waiting.usd === 0 ? (
                    <Money rate={rate} value={waiting.lbp} />
                  ) : (
                    // Part of it was collected in dollars: one total, then what is in each currency.
                    <span className="today-money">
                      <span>
                        {usdDigits(lbpToUsd(waiting.lbp, rate) + waiting.usd)}
                        <span className="today-unit">USD</span>
                      </span>
                      <span className="today-lbp">
                        {waiting.lbp > 0 ? `${formatNumber(waiting.lbp)} LBP + ` : ""}
                        {formatNumber(waiting.usd, { maxDecimals: 2 })} USD in dollars
                      </span>
                    </span>
                  )}
                </p>
                <p className="today-sub">
                  {plural(waiting.count, "collection", "collections")}
                  {waiting.oldestDayKey
                    ? ` · oldest from ${formatDayKey(waiting.oldestDayKey, { day: "numeric", month: "short" })}`
                    : ""}
                </p>
              </>
            )}
          </div>
        </section>

        <section className="today-card" aria-labelledby="today-bills">
          <h2 id="today-bills" className="today-label">
            {bills.monthKey ? `${monthName(bills.monthKey)} bills` : "Bills"}
          </h2>
          {bills.monthKey && oneStation && noMonthBills ? (
            // A station whose month is not posted yet, or that has no customers yet.
            <>
              <p className="today-sub">
                No {monthName(bills.monthKey)} bills for {oneStation} yet.
              </p>
              {bills.olderUnpaid.amount > 0 ? (
                <div className="today-split">
                  <h3 className="today-label">Unpaid from earlier months</h3>
                  <p className="today-figure">
                    <Money rate={rate} value={bills.olderUnpaid.amount} />
                  </p>
                  <p className="today-sub">
                    {plural(bills.olderUnpaid.customerCount, "customer", "customers")}
                  </p>
                </div>
              ) : null}
            </>
          ) : bills.monthKey ? (
            <>
              <p className="today-hero">
                {collectedPercent}
                <span className="today-unit">% collected</span>
              </p>
              <div
                className="today-progress"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={collectedPercent}
                aria-label={`${monthName(bills.monthKey)} bills collected`}
              >
                <div style={{ width: `${collectedPercent}%` }} />
              </div>
              <ul className="today-rows">
                <li>
                  <span>Billed</span>
                  <Money rate={rate} value={bills.billed} className="today-row-value" />
                </li>
                <li>
                  <span>Collected</span>
                  <Money rate={rate} value={bills.collected} className="today-row-value" />
                </li>
                <li>
                  <span>Still to collect</span>
                  <Money rate={rate} value={bills.remaining} className="today-row-value today-strong" />
                </li>
              </ul>
              <p className="today-sub">
                {formatNumber(bills.paidCount)} of {plural(bills.billCount, "bill", "bills")} fully paid
              </p>

              {bills.byRegion.length > 1 ? (
                <ul className="today-rows today-regions">
                  {bills.byRegion.map((region) => (
                    <li key={region.code}>
                      <span>{region.name}</span>
                      {region.billCount === 0 ? (
                        <span className="today-sub">Not posted yet</span>
                      ) : (
                        <span className="today-row-value">
                          {percentOf(region.collected, region.billed)}%
                          <span className="today-unit">
                            · {formatNumber(region.paidCount)}/{formatNumber(region.billCount)} paid
                          </span>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}

              <div className="today-split">
                <h3 className="today-label">Unpaid from earlier months</h3>
                <p className="today-figure">
                  <Money rate={rate} value={bills.olderUnpaid.amount} />
                </p>
                <p className="today-sub">
                  {bills.olderUnpaid.customerCount === 0
                    ? "No older bill is unpaid."
                    : plural(bills.olderUnpaid.customerCount, "customer", "customers")}
                </p>
              </div>
            </>
          ) : (
            <p className="today-sub">No bills have been posted yet.</p>
          )}
        </section>

        <section className="today-card" id="today-late" aria-labelledby="today-late-title">
          <h2 id="today-late-title" className="today-label">
            Large bills not paid
          </h2>
          {late.customers.length === 0 ? (
            <p className="today-sub">
              {singleLargeBillBar(late.thresholds) === null
                ? `No large bill is unpaid after the ${late.dueDay}th. Large: ${largeBillBars(late.thresholds)}.`
                : `No bill ${largeBillBars(late.thresholds)} is unpaid after the ${late.dueDay}th.`}
            </p>
          ) : (
            <>
              <p className="today-hero">
                <Money rate={rate} value={late.remaining} />
              </p>
              <p className="today-sub">{plural(late.customers.length, "customer", "customers")}</p>
              {/* A new key per station: the list goes back to its first few customers. */}
              <LateCustomers
                key={data.region}
                customers={late.customers}
                rate={rate}
                todayKey={data.todayKey}
              />
              <p className="today-sub today-late-rule">
                Bills {largeBillBars(late.thresholds)}, still unpaid after the {late.dueDay}th.
              </p>
            </>
          )}
        </section>

        {energy.monthKey && !noEnergy ? (
          <section className="today-card" aria-labelledby="today-energy">
            <h2 id="today-energy" className="today-label">
              {monthName(energy.monthKey)} energy
            </h2>
            {energy.lossPercent !== null ? (
              <p className="today-hero">
                {formatNumber(energy.lossPercent, { maxDecimals: 1 })}
                <span className="today-unit">% lost</span>
              </p>
            ) : null}
            <ul className="today-rows">
              <li>
                <span>Generator produced</span>
                {energy.generatorKwh === null ? (
                  <span className="today-sub">Not entered yet</span>
                ) : (
                  <Kwh value={energy.generatorKwh} />
                )}
              </li>
              <li>
                <span>Billed to customers</span>
                <Kwh value={energy.payingKwh} />
              </li>
              {energy.freeKwh > 0 ? (
                <li>
                  <span>Used by free customers</span>
                  <Kwh value={energy.freeKwh} />
                </li>
              ) : null}
            </ul>
            {energy.generatorKwh === null ? (
              <p className="today-sub">
                The loss shows once the generator reading is saved
                {energy.generatorMissingFor.length > 0
                  ? ` for ${energy.generatorMissingFor.join(" and ")}`
                  : ""}
                .
              </p>
            ) : null}
          </section>
        ) : null}

        <section className="today-card" aria-labelledby="today-alerts">
          <h2 id="today-alerts" className="today-label">
            Needs attention
          </h2>
          {alerts.length === 0 ? (
            <p className="today-sub">Nothing needs attention.</p>
          ) : (
            <ul className="today-alerts">
              {alerts.map((alert) => (
                <li key={`${alert.title}|${alert.detail ?? ""}`} className={`is-${alert.level}`}>
                  <span className="today-alert-dot" aria-hidden />
                  <div>
                    <p>{alert.title}</p>
                    {alert.detail ? <p className="today-sub">{alert.detail}</p> : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <footer className="today-footer">
        {/* A manager has the rest of the app too; the top line is taken by All apps. */}
        {allAppsHref && data.viewerRole === "manager" ? (
          <Link className="today-signout" href="/manager/dashboard">
            Manager dashboard
          </Link>
        ) : null}
        <button type="button" className="today-signout" onClick={onSignOut}>
          Sign out
        </button>
      </footer>
    </main>
  );
}
