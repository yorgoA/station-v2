"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { formatKwh, formatLbp, formatNumber, formatUsd, lbpToUsd } from "../../../../lib/format";
import type {
  AccountBill,
  AccountCorrection,
  AccountPayment,
  CorrectionRequest,
  CustomerAccount,
  DetailChange,
  DetailField,
  ReadingCorrectionResult
} from "../../../../lib/types/corrections";
import { Money, dayLabel, monthLabel } from "../../_lists/list-kit";

type Message = { tone: "ok" | "error"; text: string };
type ReadingPreview = Extract<ReadingCorrectionResult, { changed: true }> & { billId: string; key: string };

/** "12 500 000" or "12,500,000" typed by hand: the number, or null when it is not one. */
function typedNumber(text: string): number | null {
  const cleaned = text.replace(/[\s,]/g, "");
  if (cleaned === "") return null;
  const value = Number(cleaned);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

const counter = (value: number) => formatNumber(value, { maxDecimals: 2 });

function whenLabel(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

const DETAIL_LABELS: Record<DetailField, string> = {
  fullName: "Name",
  customerNumber: "Customer number",
  phone: "Phone",
  boxNumber: "Box",
  building: "Building",
  status: "Status",
  billingType: "Billing type",
  subscribedAmpere: "Subscribed ampere",
  fixedMonthlyAmount: "Fixed monthly amount",
  startingCounter: "Starting counter",
  discountValue: "Discount",
  discountPercent: "Discount %",
  linkedCustomers: "Linked customers"
};

/** A detail as the page shows it; an empty one reads "nothing". */
function detailText(field: DetailField, value: DetailChange["before"]): string {
  if (value === null || value === "") return "nothing";
  if (typeof value !== "number") return value;
  if (field === "fixedMonthlyAmount" || field === "discountValue") return formatLbp(value);
  if (field === "discountPercent") return `${formatNumber(value, { maxDecimals: 2 })} %`;
  if (field === "subscribedAmpere") return `${formatNumber(value, { maxDecimals: 2 })} A`;
  if (field === "startingCounter") return formatKwh(value);
  return formatNumber(value, { maxDecimals: 2 });
}

/**
 * The bills and payments of one customer, with the corrections the manager can
 * make: a wrong reading on the latest bill, a payment recorded in the app, or
 * what an old-system bill counts as paid. Each one asks for a reason and is
 * kept, before and after, in the Corrections list. The last list shows the
 * changes made to the customer's details; `refreshKey` changes when the page
 * above has just saved some.
 */
export function CustomerAccountCards({
  customerId,
  refreshKey = 0
}: {
  customerId: string;
  refreshKey?: number;
}) {
  const [account, setAccount] = useState<CustomerAccount | null>(null);
  const [loadError, setLoadError] = useState(false);
  const requestRef = useRef(0);

  const [openBillId, setOpenBillId] = useState<string | null>(null);
  const [counterDraft, setCounterDraft] = useState("");
  const [previousDraft, setPreviousDraft] = useState("");
  const [readingReason, setReadingReason] = useState("");
  const [preview, setPreview] = useState<ReadingPreview | null>(null);
  const [paidDraft, setPaidDraft] = useState("");
  const [paidReason, setPaidReason] = useState("");

  const [openPaymentId, setOpenPaymentId] = useState<string | null>(null);
  const [amountDraft, setAmountDraft] = useState("");
  const [paymentReason, setPaymentReason] = useState("");
  const [confirmingCancel, setConfirmingCancel] = useState(false);

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [photo, setPhoto] = useState("");

  const load = useCallback(async () => {
    const request = ++requestRef.current;
    try {
      const response = await fetch(`/api/manager/customers/${customerId}/account`, { cache: "no-store" });
      if (!response.ok) throw new Error(`Unexpected status ${response.status}`);
      const payload = (await response.json()) as CustomerAccount;
      if (request !== requestRef.current) return;
      setAccount(payload);
      setLoadError(false);
    } catch {
      if (request === requestRef.current) setLoadError(true);
    }
  }, [customerId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  if (loadError && !account) {
    return (
      <div className="card row-needs-change" role="alert">
        The bills and payments could not be loaded. Check the connection and reload the page.
      </div>
    );
  }
  if (!account) return <div className="card muted">Loading the bills and payments...</div>;

  const rate = account.dollarRate;
  const usd = (lbp: number) => formatUsd(lbpToUsd(lbp, rate));
  const both = (lbp: number) => `${usd(lbp)} (${formatLbp(lbp)})`;
  const canCorrect = account.correctionsInstalled;

  async function send<T>(body: CorrectionRequest): Promise<T> {
    const response = await fetch("/api/manager/corrections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const payload = (await response.json().catch(() => ({}))) as T & { error?: string };
    if (!response.ok) throw new Error(payload.error ?? "Something went wrong. Please try again.");
    return payload;
  }

  /** Runs one correction, reloads the lists, then says what happened. */
  async function run(action: () => Promise<string | null>) {
    setBusy(true);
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
      setBusy(false);
    }
  }

  function openBill(bill: AccountBill) {
    setMessage(null);
    setPreview(null);
    setOpenPaymentId(null);
    if (openBillId === bill.id) {
      setOpenBillId(null);
      return;
    }
    setOpenBillId(bill.id);
    setCounterDraft(String(bill.newCounter));
    setPreviousDraft(String(bill.previousCounter));
    setReadingReason("");
    setPaidDraft(String(bill.paid));
    setPaidReason("");
  }

  function openPayment(payment: AccountPayment) {
    setMessage(null);
    setOpenBillId(null);
    setConfirmingCancel(false);
    if (openPaymentId === payment.id) {
      setOpenPaymentId(null);
      return;
    }
    setOpenPaymentId(payment.id);
    setAmountDraft(String(payment.amount));
    setPaymentReason("");
  }

  /** The counters typed for a bill, or the sentence saying what is wrong with them. */
  function typedCounters(bill: AccountBill): { newCounter: number; previousCounter: number } | string {
    const newCounter = typedNumber(counterDraft);
    const previousCounter = bill.isFirst ? typedNumber(previousDraft) : bill.previousCounter;
    if (newCounter === null || previousCounter === null) return "Enter the counter as a number.";
    if (newCounter < previousCounter) {
      return `The counter cannot be lower than the one before (${counter(previousCounter)}).`;
    }
    if (newCounter === bill.newCounter && previousCounter === bill.previousCounter) {
      return "This is the reading already on the bill.";
    }
    return { newCounter, previousCounter };
  }

  function readingRequest(bill: AccountBill, counters: { newCounter: number; previousCounter: number }) {
    return {
      kind: "reading" as const,
      billId: bill.id,
      newCounter: counters.newCounter,
      ...(bill.isFirst ? { previousCounter: counters.previousCounter } : {})
    };
  }

  function previewReading(bill: AccountBill) {
    const counters = typedCounters(bill);
    if (typeof counters === "string") {
      setMessage({ tone: "error", text: counters });
      return;
    }
    void run(async () => {
      const answer = await send<ReadingCorrectionResult>({
        ...readingRequest(bill, counters),
        preview: true
      });
      if (answer.changed) {
        setPreview({ ...answer, billId: bill.id, key: `${counters.previousCounter}|${counters.newCounter}` });
      }
      return null;
    });
  }

  function saveReading(bill: AccountBill) {
    const counters = typedCounters(bill);
    if (typeof counters === "string") {
      setMessage({ tone: "error", text: counters });
      return;
    }
    if (readingReason.trim().length < 3) {
      setMessage({
        tone: "error",
        text: "Say why the reading is corrected: it is kept with the correction."
      });
      return;
    }
    void run(async () => {
      const answer = await send<ReadingCorrectionResult>({
        ...readingRequest(bill, counters),
        reason: readingReason.trim()
      });
      setPreview(null);
      setOpenBillId(null);
      if (!answer.changed) return null;
      const { before, after } = answer;
      const amount =
        after.amount === before.amount
          ? `The bill stays at ${usd(after.amount)}.`
          : `The bill went from ${usd(before.amount)} to ${usd(after.amount)}.`;
      return `Reading of ${monthLabel(bill.monthKey)} corrected: ${formatKwh(before.kwh)} became ${formatKwh(after.kwh)}. ${amount}`;
    });
  }

  function savePaid(bill: AccountBill) {
    const paid = typedNumber(paidDraft);
    if (paid === null) {
      setMessage({ tone: "error", text: "Enter the paid amount as a number, in LBP." });
      return;
    }
    if (paid > bill.amount) {
      setMessage({
        tone: "error",
        text: `The paid amount cannot be more than the bill (${formatLbp(bill.amount)}).`
      });
      return;
    }
    if (paid === bill.paid) {
      setMessage({ tone: "error", text: "This is the paid amount already on the bill." });
      return;
    }
    if (paidReason.trim().length < 3) {
      setMessage({
        tone: "error",
        text: "Say why the paid amount is corrected: it is kept with the correction."
      });
      return;
    }
    void run(async () => {
      await send({ kind: "paid_amount", billId: bill.id, paid, reason: paidReason.trim() });
      setOpenBillId(null);
      return `Bill of ${monthLabel(bill.monthKey)}: paid ${usd(paid)}, still to pay ${usd(bill.amount - paid)}.`;
    });
  }

  function savePayment(payment: AccountPayment, cancel: boolean) {
    const amount = cancel ? 0 : typedNumber(amountDraft);
    if (amount === null) {
      setMessage({ tone: "error", text: "Enter the amount received as a number, in LBP." });
      return;
    }
    if (!cancel && amount === payment.amount) {
      setMessage({ tone: "error", text: "This is already the amount of the payment." });
      return;
    }
    if (!cancel && amount === 0) {
      setMessage({ tone: "error", text: "To remove the payment, use Cancel this payment." });
      return;
    }
    if (paymentReason.trim().length < 3) {
      setMessage({
        tone: "error",
        text: "Say why the payment is corrected: it is kept with the correction."
      });
      return;
    }
    void run(async () => {
      await send({ kind: "payment", paymentId: payment.id, amount, reason: paymentReason.trim() });
      setOpenPaymentId(null);
      setConfirmingCancel(false);
      return cancel
        ? `Payment of ${usd(payment.amount)} cancelled. Its bills are back to what they were before it.`
        : `Payment corrected: ${usd(payment.amount)} became ${usd(amount)}. Its bills follow.`;
    });
  }

  function paymentFor(payment: AccountPayment): string {
    const months = payment.lines
      .filter((line) => !line.advance && line.monthKey)
      .map((line) => monthLabel(line.monthKey!));
    const advance = payment.lines.filter((line) => line.advance).reduce((sum, line) => sum + line.amount, 0);
    const parts = [];
    if (months.length > 0) parts.push(`Bill of ${months.join(", ")}`);
    if (advance > 0) parts.push(`${usd(advance)} kept as an advance for the next bill`);
    return parts.join(" · ") || "—";
  }

  function correctionText(correction: AccountCorrection): string {
    const month = correction.monthKey ? monthLabel(correction.monthKey) : "";
    if (correction.kind === "reading") {
      const { before, after } = correction;
      const counters =
        before.previousCounter !== after.previousCounter
          ? `counters ${counter(before.previousCounter)} to ${counter(before.newCounter)} became ${counter(after.previousCounter)} to ${counter(after.newCounter)}`
          : `counter ${counter(before.newCounter)} became ${counter(after.newCounter)}`;
      const moved =
        (after.paidTooMuch ?? 0) > 0 ? ` ${usd(after.paidTooMuch ?? 0)} paid above it was moved.` : "";
      return `Reading of ${month}: ${counters} (${formatKwh(before.kwh)} became ${formatKwh(after.kwh)}). Bill ${usd(before.amount)} became ${usd(after.amount)}.${moved}`;
    }
    if (correction.kind === "payment") {
      return correction.after.amount === 0
        ? `Payment of ${usd(correction.before.amount)} cancelled.`
        : `Payment: ${usd(correction.before.amount)} became ${usd(correction.after.amount)}.`;
    }
    return `Bill of ${month}: paid ${usd(correction.before.paid)} became ${usd(correction.after.paid)}.`;
  }

  const banner = message ? (
    <p className={`check-text ${message.tone === "error" ? "check-danger" : ""}`} role="alert">
      {message.text}
    </p>
  ) : null;

  return (
    <>
      {!canCorrect ? (
        <div className="card row-needs-change" role="alert">
          Corrections need a database update that is not installed yet. The bills and payments are shown, but
          cannot be corrected for now.
        </div>
      ) : null}

      <div className="card">
        <div className="check-head">
          <div>
            <h3 className="check-title">Bills</h3>
            <p className="muted check-text">
              Open a bill to see it, or to correct a wrong reading or a wrong paid amount. Every correction
              asks why and is kept in the list at the bottom of this page.
            </p>
          </div>
        </div>
        {account.bills.length === 0 ? (
          <p className="glance-quiet">No bill yet for this customer.</p>
        ) : (
          <div className="list-table-wrap">
            <table className="check-table">
              <thead>
                <tr>
                  <th>Month</th>
                  <th className="num account-wide">kWh</th>
                  <th className="num">Bill</th>
                  <th className="num account-wide">Paid</th>
                  <th className="num">Still to pay</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {account.bills.map((bill) => {
                  const open = openBillId === bill.id;
                  const typed = open ? typedCounters(bill) : null;
                  const typedKwh =
                    typed && typeof typed !== "string" ? typed.newCounter - typed.previousCounter : null;
                  const shownPreview =
                    open && preview && preview.billId === bill.id && typed && typeof typed !== "string"
                      ? preview.key === `${typed.previousCounter}|${typed.newCounter}`
                        ? preview
                        : null
                      : null;
                  const typedPaid = open ? typedNumber(paidDraft) : null;
                  return (
                    <Fragment key={bill.id}>
                      <tr className={`check-row${open ? " is-open" : ""}`}>
                        <td>
                          {monthLabel(bill.monthKey)}
                          {!bill.madeHere ? <span className="check-why is-quiet">Old system</span> : null}
                        </td>
                        <td className="num account-wide">{formatNumber(bill.kwh, { maxDecimals: 2 })}</td>
                        <td className="num">
                          <Money lbp={bill.amount} rate={rate} />
                        </td>
                        <td className="num account-wide">
                          <Money lbp={bill.paid} rate={rate} />
                        </td>
                        <td className="num">
                          <Money lbp={bill.remaining} rate={rate} />
                        </td>
                        <td className="num">
                          <button type="button" className="quiet-btn" onClick={() => openBill(bill)}>
                            {open ? "Close" : "Open"}
                          </button>
                        </td>
                      </tr>
                      {open ? (
                        <tr className="check-detail">
                          <td colSpan={6}>
                            <div className="check-panel">
                              {bill.photo ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  className="check-photo"
                                  src={bill.photo}
                                  alt={`Meter photo of ${monthLabel(bill.monthKey)}`}
                                  title="Open the photo"
                                  onClick={() => setPhoto(bill.photo)}
                                />
                              ) : null}
                              <div className="check-panel-body">
                                <p className="check-text">
                                  Counter before <strong>{counter(bill.previousCounter)}</strong>, counter
                                  read <strong>{counter(bill.newCounter)}</strong>: {formatKwh(bill.kwh)}.
                                  Bill: {both(bill.amount)}. Paid: {usd(bill.paid)}. Still to pay:{" "}
                                  {usd(bill.remaining)}.
                                  {!bill.madeHere ? " This bill was loaded from the old system." : ""}
                                </p>
                                {banner}

                                {canCorrect ? (
                                  <div className="check-block">
                                    <strong>The reading is wrong</strong>
                                    {bill.isLatest ? (
                                      <>
                                        <div className="check-form">
                                          {bill.isFirst ? (
                                            <label>
                                              Counter before
                                              <input
                                                type="text"
                                                inputMode="decimal"
                                                value={previousDraft}
                                                onChange={(event) => setPreviousDraft(event.target.value)}
                                              />
                                            </label>
                                          ) : null}
                                          <label>
                                            Counter read
                                            <input
                                              type="text"
                                              inputMode="decimal"
                                              value={counterDraft}
                                              onChange={(event) => setCounterDraft(event.target.value)}
                                            />
                                          </label>
                                          <button
                                            type="button"
                                            className="quiet-btn"
                                            disabled={busy || typedKwh === null}
                                            onClick={() => previewReading(bill)}
                                          >
                                            See the corrected bill
                                          </button>
                                        </div>
                                        {typedKwh !== null && !shownPreview ? (
                                          <p className="muted check-text">
                                            That makes {formatKwh(typedKwh)} instead of {formatKwh(bill.kwh)}.
                                          </p>
                                        ) : null}
                                        {shownPreview ? (
                                          <>
                                            <p className="check-text">
                                              <strong>{formatKwh(shownPreview.after.kwh)}</strong> instead of{" "}
                                              {formatKwh(shownPreview.before.kwh)}.{" "}
                                              {shownPreview.after.amount === shownPreview.before.amount ? (
                                                <>
                                                  The amount of this bill does not come from the kWh: it stays
                                                  at {both(shownPreview.after.amount)}. Only the reading
                                                  changes.
                                                </>
                                              ) : (
                                                <>
                                                  Bill: <strong>{both(shownPreview.after.amount)}</strong>{" "}
                                                  instead of {usd(shownPreview.before.amount)}. Still to pay:{" "}
                                                  {usd(shownPreview.after.remaining)}.
                                                </>
                                              )}
                                              {(shownPreview.after.paidTooMuch ?? 0) > 0
                                                ? ` ${usd(shownPreview.after.paidTooMuch ?? 0)} was already paid above the corrected bill: it goes to this customer's other unpaid bills, and what is left is kept as an advance for the next bill.`
                                                : ""}
                                            </p>
                                            <div className="check-form">
                                              <label>
                                                Why
                                                <input
                                                  type="text"
                                                  maxLength={300}
                                                  placeholder="What was wrong?"
                                                  value={readingReason}
                                                  onChange={(event) => setReadingReason(event.target.value)}
                                                />
                                              </label>
                                              <button
                                                type="button"
                                                className="success-btn"
                                                disabled={busy}
                                                onClick={() => saveReading(bill)}
                                              >
                                                Save the correction
                                              </button>
                                              <button
                                                type="button"
                                                className="quiet-btn"
                                                disabled={busy}
                                                onClick={() => setPreview(null)}
                                              >
                                                Not now
                                              </button>
                                            </div>
                                          </>
                                        ) : null}
                                      </>
                                    ) : (
                                      <p className="muted check-text">
                                        Only the latest bill can be corrected. A wrong reading in an earlier
                                        month is already made up in the bill that followed, which started from
                                        it.
                                      </p>
                                    )}
                                  </div>
                                ) : null}

                                {canCorrect && bill.amount > 0 ? (
                                  <div className="check-block">
                                    <strong>The paid amount is wrong</strong>
                                    {bill.madeHere ? (
                                      <p className="muted check-text">
                                        What is paid on this bill follows its payments: correct the payment,
                                        in the list below.
                                      </p>
                                    ) : (
                                      <>
                                        <div className="check-form">
                                          <label>
                                            Paid on this bill, in LBP
                                            <input
                                              type="text"
                                              inputMode="decimal"
                                              value={paidDraft}
                                              onChange={(event) => setPaidDraft(event.target.value)}
                                            />
                                          </label>
                                          <label>
                                            Why
                                            <input
                                              type="text"
                                              maxLength={300}
                                              placeholder="What was wrong?"
                                              value={paidReason}
                                              onChange={(event) => setPaidReason(event.target.value)}
                                            />
                                          </label>
                                          <button
                                            type="button"
                                            className="quiet-btn"
                                            disabled={busy || typedPaid === null || typedPaid === bill.paid}
                                            onClick={() => savePaid(bill)}
                                          >
                                            Save the paid amount
                                          </button>
                                        </div>
                                        <p className="muted check-text">
                                          {typedPaid !== null &&
                                          typedPaid !== bill.paid &&
                                          typedPaid <= bill.amount
                                            ? `That makes ${usd(typedPaid)} paid and ${usd(bill.amount - typedPaid)} still to pay. `
                                            : ""}
                                          For a bill of the old system only: no payment is added or removed.
                                          For money that comes in now, record a payment instead.
                                          {bill.recordedHere > 0
                                            ? ` It cannot go under ${formatLbp(bill.recordedHere)}, recorded on this bill in this app.`
                                            : ""}
                                        </p>
                                      </>
                                    )}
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
      </div>

      <div className="card">
        <div className="check-head">
          <div>
            <h3 className="check-title">Payments</h3>
            <p className="muted check-text">
              A payment recorded in this app can be corrected or cancelled, and its bills follow. A payment
              loaded from the old system cannot: correct what its bill counts as paid instead.
            </p>
          </div>
        </div>
        {account.payments.length === 0 ? (
          <p className="glance-quiet">No payment yet for this customer.</p>
        ) : (
          <div className="list-table-wrap">
            <table className="check-table">
              <thead>
                <tr>
                  <th>Day received</th>
                  <th className="num">Amount</th>
                  <th className="account-wide">Receipt</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {account.payments.map((payment) => {
                  const open = openPaymentId === payment.id;
                  const typedAmount = open ? typedNumber(amountDraft) : null;
                  return (
                    <Fragment key={payment.id}>
                      <tr className={`check-row${open ? " is-open" : ""}`}>
                        <td>
                          {payment.dayKey ? dayLabel(payment.dayKey) : "Day not recorded"}
                          {payment.source === "old" ? (
                            <span className="check-why is-quiet">Old system</span>
                          ) : null}
                          {payment.source === "credit" ? (
                            <span className="check-why is-quiet">Credit from a correction</span>
                          ) : null}
                          <span className="check-why is-quiet">{paymentFor(payment)}</span>
                        </td>
                        <td className="num">
                          <Money lbp={payment.amount} rate={rate} />
                        </td>
                        <td className="account-wide">
                          {payment.receiptUrl ? (
                            <a href={payment.receiptUrl} target="_blank" rel="noreferrer">
                              Open
                            </a>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td className="num">
                          {payment.source === "app" && canCorrect ? (
                            <button type="button" className="quiet-btn" onClick={() => openPayment(payment)}>
                              {open ? "Close" : "Correct"}
                            </button>
                          ) : null}
                        </td>
                      </tr>
                      {open ? (
                        <tr className="check-detail">
                          <td colSpan={4}>
                            <div className="check-panel">
                              <div className="check-panel-body">
                                <p className="check-text">
                                  {both(payment.amount)} received
                                  {payment.dayKey ? ` on ${dayLabel(payment.dayKey)}` : ""}.{" "}
                                  {paymentFor(payment)}.
                                  {payment.receiptUrl ? (
                                    <>
                                      {" "}
                                      <a href={payment.receiptUrl} target="_blank" rel="noreferrer">
                                        Open the receipt
                                      </a>
                                    </>
                                  ) : null}
                                </p>
                                {banner}
                                <div className="check-block">
                                  <strong>The amount is wrong</strong>
                                  <div className="check-form">
                                    <label>
                                      Amount received, in LBP
                                      <input
                                        type="text"
                                        inputMode="decimal"
                                        value={amountDraft}
                                        onChange={(event) => setAmountDraft(event.target.value)}
                                      />
                                    </label>
                                    <label>
                                      Why
                                      <input
                                        type="text"
                                        maxLength={300}
                                        placeholder="What was wrong?"
                                        value={paymentReason}
                                        onChange={(event) => setPaymentReason(event.target.value)}
                                      />
                                    </label>
                                    <button
                                      type="button"
                                      className="success-btn"
                                      disabled={
                                        busy || typedAmount === null || typedAmount === payment.amount
                                      }
                                      onClick={() => savePayment(payment, false)}
                                    >
                                      Save the correction
                                    </button>
                                  </div>
                                  <p className="muted check-text">
                                    {typedAmount !== null && typedAmount !== payment.amount && typedAmount > 0
                                      ? `That makes ${usd(typedAmount)} instead of ${usd(payment.amount)}. `
                                      : ""}
                                    The right amount pays this customer&apos;s oldest unpaid bills first, like
                                    any payment, and keeps its day and its receipt.
                                  </p>
                                </div>
                                <div className="check-block">
                                  <strong>It should not be there</strong>
                                  <p className="muted check-text">
                                    For a payment recorded twice or on the wrong customer. Its bills go back
                                    to what they were before it.
                                  </p>
                                  {confirmingCancel ? (
                                    <div className="check-form">
                                      <label>
                                        Why
                                        <input
                                          type="text"
                                          maxLength={300}
                                          placeholder="What was wrong?"
                                          value={paymentReason}
                                          onChange={(event) => setPaymentReason(event.target.value)}
                                        />
                                      </label>
                                      <button
                                        type="button"
                                        className="quiet-btn"
                                        disabled={busy}
                                        onClick={() => setConfirmingCancel(false)}
                                      >
                                        Keep it
                                      </button>
                                      <button
                                        type="button"
                                        className="danger-btn"
                                        disabled={busy}
                                        onClick={() => savePayment(payment, true)}
                                      >
                                        Yes, cancel this payment
                                      </button>
                                    </div>
                                  ) : (
                                    <div className="check-actions">
                                      <button
                                        type="button"
                                        className="quiet-btn"
                                        disabled={busy}
                                        onClick={() => setConfirmingCancel(true)}
                                      >
                                        Cancel this payment
                                      </button>
                                    </div>
                                  )}
                                </div>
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
      </div>

      <div className="card">
        <div className="check-head">
          <div>
            <h3 className="check-title">Corrections</h3>
            <p className="muted check-text">
              Every correction made on this customer&apos;s bills and payments. This list cannot be changed.
            </p>
          </div>
        </div>
        {!openBillId && !openPaymentId ? banner : null}
        {account.corrections.length === 0 ? (
          <p className="glance-quiet">No correction was made for this customer.</p>
        ) : (
          <div className="list-table-wrap">
            <table className="check-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>What changed</th>
                  <th>Why</th>
                  <th className="account-wide">By</th>
                </tr>
              </thead>
              <tbody>
                {account.corrections.map((correction) => (
                  <tr key={correction.id}>
                    <td>{whenLabel(correction.at)}</td>
                    <td>{correctionText(correction)}</td>
                    <td>{correction.reason}</td>
                    <td className="account-wide">{correction.by ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <div className="check-head">
          <div>
            <h3 className="check-title">Changes to the customer&apos;s details</h3>
            <p className="muted check-text">
              Every change made to the details at the top of this page, by the manager or the employee. This
              list cannot be changed.
            </p>
          </div>
        </div>
        {account.detailChanges.length === 0 ? (
          <p className="glance-quiet">No change was made to this customer&apos;s details.</p>
        ) : (
          <div className="list-table-wrap">
            <table className="check-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>What changed</th>
                  <th>By</th>
                </tr>
              </thead>
              <tbody>
                {account.detailChanges.map((entry) => (
                  <tr key={entry.id}>
                    <td>{whenLabel(entry.at)}</td>
                    <td>
                      {entry.changes.map((change) => (
                        <div key={change.field}>
                          {DETAIL_LABELS[change.field]}: {detailText(change.field, change.before)} →{" "}
                          <strong>{detailText(change.field, change.after)}</strong>
                        </div>
                      ))}
                    </td>
                    <td>{entry.by ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {photo ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Meter photo">
          <div className="modal-card">
            <div className="row-between">
              <h3 style={{ margin: 0 }}>Meter photo</h3>
              <button type="button" onClick={() => setPhoto("")}>
                Close
              </button>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photo} alt="Meter, full size" style={{ width: "100%", height: "auto" }} />
          </div>
        </div>
      ) : null}
    </>
  );
}
