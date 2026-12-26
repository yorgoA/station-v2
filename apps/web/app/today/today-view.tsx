import Link from "next/link";
import { formatNumber, formatUsd, lbpToUsd, percentOf, usdDigits } from "../../lib/format";
import { STATION_TIME_ZONE } from "../../lib/today/station-day";
import type { TodayResponse } from "../../lib/types/today";

type TodayViewProps = {
  data: TodayResponse;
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

export function TodayView({
  data,
  refreshing,
  refreshError,
  onRefresh,
  onSignOut,
  allAppsHref
}: TodayViewProps) {
  const { cash, bills, energy, alerts } = data;
  const late = data.lateLargeBills;
  const rate = data.dollarRate;
  const largeBill = `${formatNumber(late.thresholdUsd)} USD`;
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
      {/* One way back at the top. A manager goes back to the dashboard (its menu has All apps);
          an owner has this page only, so the way back is the portal, to open another app. */}
      {data.viewerRole === "manager" ? (
        <Link href="/manager/dashboard" className="back-link">
          &larr; Manager dashboard
        </Link>
      ) : allAppsHref ? (
        <a href={allAppsHref} className="back-link">
          &larr; All apps
        </a>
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

      {late.customers.length > 0 ? (
        <a href="#today-late" className="today-banner">
          <span className="today-alert-dot" aria-hidden />
          <span>
            <strong>{plural(late.customers.length, "customer", "customers")}</strong> with a bill above{" "}
            {largeBill} not paid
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
          {cash.todayCount === 0 ? "No payment recorded yet" : plural(cash.todayCount, "payment", "payments")}
          {" · "}yesterday {formatUsd(lbpToUsd(cash.yesterdayTotal, rate))}
        </p>

        <ul className="today-rows">
          {cash.byRegion.map((region) => (
            <li key={region.code}>
              <span>{region.name}</span>
              <Money rate={rate} value={region.total} className="today-row-value" />
            </li>
          ))}
        </ul>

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
                    style={{ height: `${busiestDay > 0 ? Math.max(4, (day.total / busiestDay) * 100) : 4}%` }}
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
        {bills.monthKey ? (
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
            No bill above {largeBill} is unpaid after the {late.dueDay}th.
          </p>
        ) : (
          <>
            <p className="today-hero">
              <Money rate={rate} value={late.remaining} />
            </p>
            <p className="today-sub">{plural(late.customers.length, "customer", "customers")}</p>
            <ul className="today-late">
              {late.customers.map((customer) => (
                <li key={customer.customerNumber}>
                  <div className="today-late-main">
                    <span className="today-late-name">{customer.customerName}</span>
                    <Money rate={rate} value={customer.remaining} className="today-row-value" />
                  </div>
                  <p className="today-sub">
                    {customer.customerNumber} · {customer.regionName} ·{" "}
                    {customer.billCount === 1
                      ? `${monthLabel(customer.oldestMonthKey, data.todayKey)} bill`
                      : `${formatNumber(customer.billCount)} bills since ${monthLabel(customer.oldestMonthKey, data.todayKey)}`}{" "}
                    · {plural(customer.daysLate, "day", "days")} late
                  </p>
                </li>
              ))}
            </ul>
            <p className="today-sub today-late-rule">
              Bills above {largeBill}, still unpaid after the {late.dueDay}th.
            </p>
          </>
        )}
      </section>

      {energy.monthKey ? (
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

      <footer className="today-footer">
        {allAppsHref && data.viewerRole === "manager" ? (
          <a className="today-signout" href={allAppsHref}>
            All apps
          </a>
        ) : null}
        <button type="button" className="today-signout" onClick={onSignOut}>
          Sign out
        </button>
      </footer>
    </main>
  );
}
