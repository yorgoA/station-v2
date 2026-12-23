"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppShell } from "../../../_components/app-shell";
import { managerNavItems } from "../../../_components/role-nav";
import { formatKwh, formatLbp, formatNumber, formatUsd, lbpToUsd } from "../../../../lib/format";
import { STATION_TIME_ZONE } from "../../../../lib/today/station-day";
import type { CheckRow, CheckTotals, ReadingFlag, ReadingsCheck } from "../../../../lib/types/readings-check";
import { Money, ShowAll, matchesSearch, monthLabel, plural, useFirstRows } from "../../_lists/list-kit";

/**
 * The manager's check before a month's bills are posted. Only the unusual
 * lines are listed: nothing has to be approved one by one. A wrong reading is
 * corrected here, and one button posts the bills.
 */

const FLAG_LABELS: Record<ReadingFlag, string> = {
  not_ready: "Bill cannot be made",
  amount_change: "Amount change asked",
  sent_back: "You sent it back",
  far_above: "Far above usual",
  no_consumption: "No consumption",
  far_below: "Far below usual"
};

type Message = { tone: "ok" | "error"; text: string };

function whenLabel(iso: string | null): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: STATION_TIME_ZONE
  }).format(new Date(iso));
}

const kwhDigits = (value: number) => formatNumber(value, { maxDecimals: 1 });

/** "+4%" against last month, or nothing when there is nothing to compare with. */
function changeLabel(now: number | null, before: number | null | undefined): string {
  if (now === null || before == null || before <= 0) return "";
  const change = Math.round(((now - before) / before) * 100);
  if (change === 0) return "same as last month";
  return `${change > 0 ? "+" : "−"}${Math.abs(change)}% on last month`;
}

/** Why this line is listed, in a few words, with the number that explains it. */
function whyOf(row: CheckRow, flag: ReadingFlag): string {
  if (flag === "far_above" || flag === "far_below") {
    return `Far ${flag === "far_above" ? "above" : "below"} the usual ${kwhDigits(row.usualKwh ?? 0)} kWh`;
  }
  if (flag === "no_consumption" && row.usualKwh !== null) {
    return `${FLAG_LABELS[flag]} (usually ${kwhDigits(row.usualKwh)} kWh)`;
  }
  if (flag === "amount_change" && row.amountChange?.decision) {
    return row.amountChange.decision === "approved" ? "Amount change approved" : "Amount change refused";
  }
  if (flag === "not_ready" && row.notReady) return row.notReady;
  return FLAG_LABELS[flag];
}

function SummaryTile({
  label,
  value,
  unit,
  small,
  sub,
  tone
}: {
  label: string;
  value: string | null;
  unit?: string;
  small?: string;
  sub: string;
  tone: "money" | "energy";
}) {
  return (
    <div className={`card glance-tile is-${tone}${value === null ? " is-empty" : ""}`}>
      <p className="glance-tile-label">{label}</p>
      <p className="glance-tile-value">
        {value ?? "—"}
        {value !== null && unit ? <span className="glance-unit">{unit}</span> : null}
      </p>
      {value !== null && small ? <p className="glance-tile-lbp">{small}</p> : null}
      <p className="glance-tile-sub">{sub}</p>
    </div>
  );
}

export default function ManagerReadingsCheckPage() {
  const params = useParams<{ batchId: string }>();
  const batchId = params?.batchId ?? "";

  const [check, setCheck] = useState<ReadingsCheck | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const requestRef = useRef(0);

  const [view, setView] = useState<"look" | "all">("look");
  const [search, setSearch] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [counterDraft, setCounterDraft] = useState("");
  const [noteDraft, setNoteDraft] = useState("");
  /** Lines the manager wants the employee to redo, with the note for each. Sent in one go. */
  const [sendBack, setSendBack] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"reading" | "amount" | "price" | "post" | "send" | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [confirmingPost, setConfirmingPost] = useState(false);
  const [photo, setPhoto] = useState("");
  const [priceDraft, setPriceDraft] = useState("");
  const [rateDraft, setRateDraft] = useState("");

  const load = useCallback(async () => {
    if (!batchId) return;
    const request = ++requestRef.current;
    setLoading(true);
    try {
      const response = await fetch(`/api/billing/batches/${batchId}/check`, { cache: "no-store" });
      if (request !== requestRef.current) return;
      if (response.status === 404) {
        setNotFound(true);
        return;
      }
      if (!response.ok) throw new Error(`Unexpected status ${response.status}`);
      const payload = (await response.json()) as ReadingsCheck;
      if (request !== requestRef.current) return;
      setCheck(payload);
      setLoadError(null);
    } catch {
      if (request === requestRef.current) {
        setLoadError("The readings could not be loaded. Check the connection and try again.");
      }
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, [batchId]);

  useEffect(() => {
    void load();
  }, [load]);

  const allRows = useMemo(() => check?.rows ?? [], [check]);
  const searching = search.trim() !== "";
  // While the month is back with the employee, the lines of interest are the ones sent back.
  const sentBackOnly = check?.batch.status === "changes_requested";
  const toLookAt = useMemo(
    () => allRows.filter((row) => (sentBackOnly ? row.flags.includes("sent_back") : row.flags.length > 0)),
    [allRows, sentBackOnly]
  );
  const rows = useMemo(
    () =>
      // A search looks through every line, so that any customer can be found.
      searching
        ? allRows.filter((row) => matchesSearch(search, row.customerName, row.customerNumber))
        : view === "all"
          ? allRows
          : toLookAt,
    [allRows, toLookAt, search, searching, view]
  );
  const { shown, hidden, showAll } = useFirstRows(rows, `${batchId}|${view}|${search}`);

  if (notFound) {
    return (
      <AppShell
        title="Readings not found"
        subtitle="No month of readings matches this address"
        navItems={managerNavItems}
        appName="Station V2 - Manager"
        activeHref="/manager/approvals"
      >
        <Link href="/manager/approvals" className="back-link">
          &larr; Approvals
        </Link>
      </AppShell>
    );
  }

  const batch = check?.batch ?? null;
  const title = batch ? `${monthLabel(batch.monthKey)} — ${batch.regionName}` : "Readings";
  const waiting = batch?.status === "pending_review";
  const posted = batch?.status === "approved_posted";
  const withEmployee = batch?.status === "changes_requested";
  const rate = check?.dollarRate ?? 0;
  const usd = (lbp: number) => formatUsd(lbpToUsd(lbp, rate));
  const sendBackIds = Object.keys(sendBack);
  const priceMissing = Boolean(check && waiting && check.kwhPrice === null);
  const undecidedChanges = allRows.filter((row) => row.amountChange && !row.amountChange.decision).length;
  const notReadyLines = allRows.filter((row) => row.notReady !== null).length;
  const canPost =
    waiting && !priceMissing && check?.blocking === 0 && sendBackIds.length === 0 && busy === null;

  function open(row: CheckRow) {
    if (openId === row.itemId) {
      setOpenId(null);
      return;
    }
    setOpenId(row.itemId);
    setCounterDraft(String(row.newCounter));
    setNoteDraft(sendBack[row.itemId] ?? "");
  }

  async function post<T>(url: string, body: unknown, method = "POST"): Promise<T> {
    const response = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const payload = (await response.json().catch(() => ({}))) as T & { error?: string };
    if (!response.ok) throw new Error(payload.error ?? "Something went wrong. Please try again.");
    return payload;
  }

  async function run(what: NonNullable<typeof busy>, action: () => Promise<string | null>) {
    setBusy(what);
    setMessage(null);
    try {
      const done = await action();
      await load();
      if (done) setMessage({ tone: "ok", text: done });
    } catch (error) {
      setMessage({
        tone: "error",
        text: error instanceof Error ? error.message : "Something went wrong. Please try again."
      });
    } finally {
      setBusy(null);
    }
  }

  function saveReading(row: CheckRow) {
    const newCounter = Number(counterDraft);
    if (counterDraft.trim() === "" || !Number.isFinite(newCounter)) {
      setMessage({ tone: "error", text: "Enter the counter as a number." });
      return;
    }
    if (newCounter < row.previousCounter) {
      setMessage({
        tone: "error",
        text: `The counter cannot be lower than last month's (${formatNumber(row.previousCounter, { maxDecimals: 2 })}).`
      });
      return;
    }
    void run("reading", async () => {
      const answer = await post<{ changed: boolean; kwh: number }>(
        `/api/billing/batches/${batchId}/readings`,
        {
          itemId: row.itemId,
          newCounter
        }
      );
      if (!answer.changed) return null;
      setOpenId(null);
      return `Reading of ${row.customerName} (${row.customerNumber}) corrected: ${formatKwh(row.kwh)} became ${formatKwh(answer.kwh)}.`;
    });
  }

  function decideAmountChange(row: CheckRow, decision: "approved" | "rejected") {
    void run("amount", async () => {
      await post(`/api/billing/batches/${batchId}/fixed-amount-proposal`, { itemId: row.itemId, decision });
      return decision === "approved"
        ? `New monthly amount of ${row.customerName} approved: this bill uses it.`
        : `Amount change of ${row.customerName} refused: the amount stays as it was.`;
    });
  }

  function savePrice() {
    if (!batch) return;
    const kwhPrice = Number(priceDraft);
    if (priceDraft.trim() === "" || !Number.isFinite(kwhPrice) || kwhPrice <= 0) {
      setMessage({ tone: "error", text: "Enter the price of one kWh, in LBP." });
      return;
    }
    const usdRate = rateDraft.trim() === "" ? rate : Number(rateDraft);
    if (!Number.isFinite(usdRate) || usdRate <= 0) {
      setMessage({ tone: "error", text: "Enter the dollar rate as a number, in LBP for 1 USD." });
      return;
    }
    void run("price", async () => {
      await post("/api/settings/pricing/kwh-tariff", { monthKey: batch.monthKey, kwhPrice, usdRate }, "PUT");
      setPriceDraft("");
      return `Price of ${monthLabel(batch.monthKey)} saved: ${formatLbp(kwhPrice)} for one kWh.`;
    });
  }

  function postBills() {
    if (!batch) return;
    setConfirmingPost(false);
    void run("post", async () => {
      await post(`/api/billing/batches/${batchId}/approve`, undefined);
      setOpenId(null);
      return `The bills of ${title} are posted.`;
    });
  }

  function sendToEmployee() {
    void run("send", async () => {
      await post(`/api/billing/batches/${batchId}/review`, {
        // Every line gets an answer, as the employee's page expects: only the noted ones are to redo.
        decisions: allRows.map((row) =>
          sendBack[row.itemId] !== undefined
            ? { rowId: row.itemId, state: "changes_needed", note: sendBack[row.itemId] }
            : { rowId: row.itemId, state: "approved" }
        )
      });
      setSendBack({});
      setOpenId(null);
      return "Sent back to the employee. The readings come back here once corrected.";
    });
  }

  function totalsSub(last: (CheckTotals & { monthKey: string }) | null, text: (last: CheckTotals) => string) {
    return last ? `${monthLabel(last.monthKey)}: ${text(last)}` : "No bills last month to compare with";
  }

  return (
    <AppShell
      title={title}
      subtitle={
        posted
          ? "These bills are posted"
          : withEmployee
            ? "Back with the employee"
            : "Check, then post the bills"
      }
      navItems={managerNavItems}
      appName="Station V2 - Manager"
      activeHref="/manager/approvals"
    >
      <Link href="/manager/approvals" className="back-link">
        &larr; Approvals
      </Link>

      {loadError ? (
        <div className="card row-needs-change" role="alert">
          {loadError}
        </div>
      ) : null}
      {!check && loading ? <div className="card">Loading...</div> : null}

      {check && batch ? (
        <div className={loading ? "glance-body is-loading" : "glance-body"}>
          <div className="check-grid">
            <SummaryTile
              tone="money"
              label={posted ? "Bills posted" : "Bills to post"}
              value={check.totals.amount === null ? null : formatNumber(check.totals.bills)}
              sub={totalsSub(check.lastMonth, (last) => plural(last.bills, "bill", "bills"))}
            />
            <SummaryTile
              tone="energy"
              label="Consumption billed"
              value={kwhDigits(check.totals.kwh)}
              unit="kWh"
              small={changeLabel(check.totals.kwh, check.lastMonth?.kwh)}
              sub={totalsSub(check.lastMonth, (last) => formatKwh(last.kwh))}
            />
            <SummaryTile
              tone="money"
              label="Total of the bills"
              value={check.totals.amount === null ? null : formatNumber(lbpToUsd(check.totals.amount, rate))}
              unit="USD"
              small={
                check.totals.amount === null
                  ? undefined
                  : [
                      formatLbp(check.totals.amount),
                      changeLabel(check.totals.amount, check.lastMonth?.amount)
                    ]
                      .filter(Boolean)
                      .join(" · ")
              }
              sub={totalsSub(check.lastMonth, (last) => (last.amount === null ? "—" : usd(last.amount)))}
            />
          </div>

          {message ? (
            <div
              className={message.tone === "ok" ? "card row-approved" : "card row-needs-change"}
              role={message.tone === "ok" ? "status" : "alert"}
            >
              {message.text}
            </div>
          ) : null}

          {priceMissing ? (
            <div className="card row-needs-change">
              <p className="check-title">The price of one kWh is not set for {monthLabel(batch.monthKey)}</p>
              <p className="muted check-text">
                Without it the bills cannot be calculated. It is saved in the same place as Settings, Pricing.
              </p>
              <div className="check-form">
                <label htmlFor="check-kwh-price">
                  Price of one kWh (LBP)
                  <input
                    id="check-kwh-price"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    value={priceDraft}
                    onChange={(event) => setPriceDraft(event.target.value)}
                  />
                </label>
                <label htmlFor="check-usd-rate">
                  Dollar rate of the month (LBP for 1 USD)
                  <input
                    id="check-usd-rate"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    placeholder={formatNumber(rate)}
                    value={rateDraft}
                    onChange={(event) => setRateDraft(event.target.value)}
                  />
                </label>
                <button type="button" className="success-btn" onClick={savePrice} disabled={busy !== null}>
                  {busy === "price" ? "Saving..." : "Save the price"}
                </button>
              </div>
            </div>
          ) : null}

          {withEmployee ? (
            <div className="card row-needs-change">
              <p className="check-title">
                Sent back to the employee{batch.reviewedAt ? ` on ${whenLabel(batch.reviewedAt)}` : ""}
              </p>
              <p className="muted check-text">
                The lines to redo are listed below with your notes. Nothing can be posted until the readings
                are sent again.
              </p>
            </div>
          ) : null}

          {posted ? (
            <div className="card row-approved">
              <p className="check-title">
                Posted{batch.reviewedAt ? ` on ${whenLabel(batch.reviewedAt)}` : ""}: the bills are final
              </p>
              <p className="check-text">
                <Link href={`/manager/bills?month=${batch.monthKey}&region=${batch.regionCode}`}>
                  See the bills of {title} &rarr;
                </Link>
              </p>
            </div>
          ) : (
            <div className="card">
              <div className="check-head">
                <div>
                  <p className="check-title">
                    {searching
                      ? plural(rows.length, "line found", "lines found")
                      : view === "look"
                        ? withEmployee
                          ? `${plural(toLookAt.length, "line", "lines")} sent back`
                          : toLookAt.length === 0
                            ? "Nothing unusual"
                            : `${plural(toLookAt.length, "line", "lines")} to look at`
                        : `All ${plural(check.lines, "line", "lines")}`}
                    {searching || view === "look" ? (
                      <span className="muted"> of {formatNumber(check.lines)}</span>
                    ) : null}
                  </p>
                  <p className="muted check-text">
                    {batch.submittedBy ? `Sent by ${batch.submittedBy}` : "Sent"}
                    {batch.submittedAt ? ` on ${whenLabel(batch.submittedAt)}` : ""}. A line is listed when a
                    customer consumed nothing, {check.rules.farTimes} times more or {check.rules.farTimes}{" "}
                    times less than usual, or when an amount change is asked. The others need no action.
                  </p>
                </div>
                <div className="check-tools">
                  <div className="check-switch" role="group" aria-label="Lines shown">
                    <button
                      type="button"
                      className={view === "look" ? "is-on" : ""}
                      aria-pressed={view === "look"}
                      onClick={() => setView("look")}
                    >
                      {withEmployee ? "Sent back" : "To look at"} ({formatNumber(toLookAt.length)})
                    </button>
                    <button
                      type="button"
                      className={view === "all" ? "is-on" : ""}
                      aria-pressed={view === "all"}
                      onClick={() => setView("all")}
                    >
                      All ({formatNumber(check.lines)})
                    </button>
                  </div>
                  <input
                    type="search"
                    aria-label="Find a customer"
                    placeholder="Find a customer"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </div>
              </div>

              {rows.length === 0 ? (
                <p className="muted glance-quiet">
                  {searching
                    ? "No line matches this customer."
                    : "No reading is unusual this month. The bills can be posted."}
                </p>
              ) : (
                <div className="list-table-wrap">
                  <table className="check-table">
                    <thead>
                      <tr>
                        <th>Customer</th>
                        <th className="num">kWh last month</th>
                        <th className="num">kWh this month</th>
                        <th className="num">Bill</th>
                        <th className="list-wide" aria-label="Open" />
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map((row) => {
                        const isOpen = openId === row.itemId;
                        const marked = sendBack[row.itemId] !== undefined;
                        const draftCounter = Number(counterDraft);
                        const draftKwh =
                          counterDraft.trim() !== "" && Number.isFinite(draftCounter)
                            ? draftCounter - row.previousCounter
                            : null;
                        return (
                          <Fragment key={row.itemId}>
                            <tr className={isOpen ? "check-row is-open" : "check-row"}>
                              <td>
                                <button
                                  type="button"
                                  className="link-btn check-name"
                                  aria-expanded={isOpen}
                                  onClick={() => open(row)}
                                >
                                  {row.customerName}
                                </button>{" "}
                                <span className="muted">{row.customerNumber}</span>
                                {row.flags.map((flag) => (
                                  <span
                                    key={flag}
                                    className={
                                      flag === "sent_back" ||
                                      (flag === "amount_change" && row.amountChange?.decision)
                                        ? "check-why is-quiet"
                                        : "check-why"
                                    }
                                  >
                                    {whyOf(row, flag)}
                                  </span>
                                ))}
                                {marked ? <span className="check-why is-quiet">To send back</span> : null}
                              </td>
                              <td className="num">
                                {!row.hasMeter || row.lastMonthKwh === null ? (
                                  <span className="muted">—</span>
                                ) : (
                                  kwhDigits(row.lastMonthKwh)
                                )}
                              </td>
                              <td className="num">
                                {row.hasMeter ? (
                                  <strong>{kwhDigits(row.kwh)}</strong>
                                ) : (
                                  <span className="muted">Set amount</span>
                                )}
                              </td>
                              <td className="num">
                                {row.isFree ? (
                                  <span className="muted">Free</span>
                                ) : row.amount === null ? (
                                  <span className="muted">—</span>
                                ) : (
                                  <Money lbp={row.amount} rate={rate} />
                                )}
                              </td>
                              <td className="num list-wide">
                                <button type="button" className="quiet-btn" onClick={() => open(row)}>
                                  {isOpen ? "Close" : "Look"}
                                </button>
                              </td>
                            </tr>
                            {isOpen ? (
                              <tr className="check-detail">
                                <td colSpan={5}>
                                  <div className="check-panel">
                                    {row.photo ? (
                                      // eslint-disable-next-line @next/next/no-img-element
                                      <img
                                        className="check-photo"
                                        src={row.photo}
                                        alt={`Meter of ${row.customerName}`}
                                        title="Open the photo"
                                        onClick={() => setPhoto(row.photo)}
                                      />
                                    ) : null}
                                    <div className="check-panel-body">
                                      {row.hasMeter ? (
                                        <p className="check-text">
                                          Counter last month{" "}
                                          <strong>
                                            {formatNumber(row.previousCounter, { maxDecimals: 2 })}
                                          </strong>
                                          , counter read{" "}
                                          <strong>{formatNumber(row.newCounter, { maxDecimals: 2 })}</strong>:{" "}
                                          {formatKwh(row.kwh)}.{" "}
                                          {row.usualKwh === null
                                            ? "First bill of this customer: nothing to compare with."
                                            : `Usual: ${formatKwh(row.usualKwh)}, the middle of the last ${check.rules.usualMonths} months.`}
                                          {row.amount !== null && !row.isFree
                                            ? ` Bill: ${usd(row.amount)} (${formatLbp(row.amount)}).`
                                            : ""}
                                          {row.lastMonthAmount !== null && !row.isFree
                                            ? ` Bill of last month: ${usd(row.lastMonthAmount)}.`
                                            : ""}
                                        </p>
                                      ) : (
                                        <p className="check-text">
                                          This customer pays a set amount every month: no meter is read.
                                          {row.lastMonthAmount !== null
                                            ? ` Bill of last month: ${usd(row.lastMonthAmount)}.`
                                            : ""}
                                        </p>
                                      )}
                                      {row.isFree || row.isMonitor ? (
                                        <p className="muted check-text">
                                          {row.isMonitor ? "Monitor meter" : "Free customer"}: never charged,
                                          so never listed as unusual.
                                        </p>
                                      ) : null}
                                      {row.sentBackNote !== null ? (
                                        <p className="check-text">
                                          Your note when you sent it back: {row.sentBackNote || "—"}
                                          {row.employeeChange ? (
                                            <>
                                              <br />
                                              Changed by the employee since: {row.employeeChange}
                                            </>
                                          ) : null}
                                        </p>
                                      ) : null}
                                      {row.notReady ? (
                                        <p className="check-text check-danger">
                                          {row.notReady}. Set it on the customer&apos;s page, then open this
                                          check again: the bills cannot be posted before.
                                        </p>
                                      ) : null}

                                      {row.amountChange ? (
                                        <div className="check-block">
                                          <p className="check-text">
                                            {row.amountChange.decision ? (
                                              "The employee asked for a monthly amount of "
                                            ) : (
                                              <>
                                                The employee asks to change the monthly amount from{" "}
                                                <strong>{usd(row.amountChange.current)}</strong> (
                                                {formatLbp(row.amountChange.current)}) to{" "}
                                              </>
                                            )}
                                            <strong>{usd(row.amountChange.proposed)}</strong> (
                                            {formatLbp(row.amountChange.proposed)}).
                                            {row.amountChange.note ? ` Reason: ${row.amountChange.note}` : ""}
                                          </p>
                                          {row.amountChange.decision ? (
                                            <p className="muted check-text">
                                              {row.amountChange.decision === "approved"
                                                ? "You approved it: the customer's amount is updated and this bill uses it."
                                                : "You refused it: the customer's amount stays as it was."}
                                            </p>
                                          ) : waiting ? (
                                            <div className="check-actions">
                                              <button
                                                type="button"
                                                className="success-btn"
                                                disabled={busy !== null}
                                                onClick={() => decideAmountChange(row, "approved")}
                                              >
                                                Approve the new amount
                                              </button>
                                              <button
                                                type="button"
                                                className="quiet-btn"
                                                disabled={busy !== null}
                                                onClick={() => decideAmountChange(row, "rejected")}
                                              >
                                                Refuse
                                              </button>
                                            </div>
                                          ) : null}
                                        </div>
                                      ) : null}

                                      {waiting && row.hasMeter ? (
                                        <div className="check-block">
                                          <div className="check-form">
                                            <label htmlFor={`check-counter-${row.itemId}`}>
                                              Wrong reading? Correct the counter
                                              <input
                                                id={`check-counter-${row.itemId}`}
                                                type="number"
                                                inputMode="decimal"
                                                min={row.previousCounter}
                                                value={counterDraft}
                                                onChange={(event) => setCounterDraft(event.target.value)}
                                              />
                                            </label>
                                            <button
                                              type="button"
                                              className="success-btn"
                                              disabled={busy !== null || draftCounter === row.newCounter}
                                              onClick={() => saveReading(row)}
                                            >
                                              {busy === "reading" ? "Saving..." : "Save the correction"}
                                            </button>
                                          </div>
                                          {draftKwh !== null && draftCounter !== row.newCounter ? (
                                            <p
                                              className={
                                                draftKwh < 0 ? "check-text check-danger" : "muted check-text"
                                              }
                                            >
                                              {draftKwh < 0
                                                ? "Lower than last month's counter."
                                                : `That makes ${formatKwh(draftKwh)} instead of ${formatKwh(row.kwh)}. The bill is recalculated with the same rule.`}
                                            </p>
                                          ) : null}
                                        </div>
                                      ) : null}

                                      {waiting ? (
                                        <div className="check-block">
                                          <div className="check-form">
                                            <label htmlFor={`check-note-${row.itemId}`}>
                                              Or ask the employee to redo this line
                                              <input
                                                id={`check-note-${row.itemId}`}
                                                type="text"
                                                maxLength={300}
                                                placeholder="What should be checked?"
                                                value={noteDraft}
                                                onChange={(event) => setNoteDraft(event.target.value)}
                                              />
                                            </label>
                                            <button
                                              type="button"
                                              className="quiet-btn"
                                              disabled={busy !== null || noteDraft.trim() === ""}
                                              onClick={() => {
                                                setSendBack((current) => ({
                                                  ...current,
                                                  [row.itemId]: noteDraft.trim()
                                                }));
                                                setOpenId(null);
                                              }}
                                            >
                                              {marked ? "Change the note" : "Add to the lines to send back"}
                                            </button>
                                            {marked ? (
                                              <button
                                                type="button"
                                                className="quiet-btn"
                                                disabled={busy !== null}
                                                onClick={() => {
                                                  setSendBack((current) => {
                                                    const next = { ...current };
                                                    delete next[row.itemId];
                                                    return next;
                                                  });
                                                  setNoteDraft("");
                                                }}
                                              >
                                                Do not send back
                                              </button>
                                            ) : null}
                                          </div>
                                        </div>
                                      ) : null}
                                    </div>
                                  </div>
                                </td>
                              </tr>
                            ) : null}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <ShowAll hidden={hidden} total={rows.length} onShowAll={showAll} />
            </div>
          )}

          {waiting ? (
            <div className="card check-post">
              <p className="check-title">Post the bills of {title}</p>
              <p className="check-text">
                {check.totals.amount === null ? (
                  "The total shows here once the price of one kWh is set."
                ) : (
                  <>
                    {plural(check.totals.bills, "bill", "bills")} for{" "}
                    <strong>{usd(check.totals.amount)}</strong> ({formatLbp(check.totals.amount)}).{" "}
                    {check.lastMonth
                      ? `${monthLabel(check.lastMonth.monthKey)} was ${plural(check.lastMonth.bills, "bill", "bills")} for ${usd(check.lastMonth.amount)}.`
                      : "There are no bills last month to compare with."}
                  </>
                )}
              </p>
              {priceMissing || undecidedChanges > 0 || notReadyLines > 0 || sendBackIds.length > 0 ? (
                <ul className="check-stops">
                  {priceMissing ? <li>Set the price of one kWh first, at the top of this page.</li> : null}
                  {undecidedChanges > 0 ? (
                    <li>
                      {plural(undecidedChanges, "amount change is", "amount changes are")} waiting for your
                      answer.
                    </li>
                  ) : null}
                  {notReadyLines > 0 ? (
                    <li>{plural(notReadyLines, "bill", "bills")} cannot be made yet: see the first lines.</li>
                  ) : null}
                  {sendBackIds.length > 0 ? (
                    <li>
                      {plural(sendBackIds.length, "line is", "lines are")} marked to send back. Use the second
                      button, or remove the mark to post now.
                    </li>
                  ) : null}
                </ul>
              ) : null}
              {confirmingPost ? (
                <div className="check-actions">
                  <span>Posting writes the final bills. It cannot be undone.</span>
                  <button type="button" className="success-btn" disabled={busy !== null} onClick={postBills}>
                    Yes, post the bills
                  </button>
                  <button
                    type="button"
                    className="quiet-btn"
                    disabled={busy !== null}
                    onClick={() => setConfirmingPost(false)}
                  >
                    Not yet
                  </button>
                </div>
              ) : (
                <div className="check-actions">
                  <button
                    type="button"
                    className="success-btn"
                    disabled={!canPost}
                    onClick={() => setConfirmingPost(true)}
                  >
                    {busy === "post" ? "Posting..." : "Post the bills"}
                  </button>
                  {sendBackIds.length > 0 ? (
                    <button
                      type="button"
                      className="warning-btn"
                      disabled={busy !== null}
                      onClick={sendToEmployee}
                    >
                      {busy === "send"
                        ? "Sending..."
                        : `Send ${plural(sendBackIds.length, "line", "lines")} back to the employee`}
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      {photo ? (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Meter photo"
          onClick={() => setPhoto("")}
        >
          <div className="modal-card" onClick={(event) => event.stopPropagation()}>
            <div className="row-between">
              <h3 style={{ margin: 0 }}>Meter photo</h3>
              <button type="button" className="quiet-btn" onClick={() => setPhoto("")}>
                Close
              </button>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photo} alt="Meter" style={{ width: "100%", height: "auto", marginTop: 12 }} />
          </div>
        </div>
      ) : null}
    </AppShell>
  );
}
