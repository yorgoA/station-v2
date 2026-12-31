"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AppShell } from "../../_components/app-shell";
import { employeeNavItems } from "../../_components/role-nav";
import { type EmployeePayment, type EmployeeRegion } from "../../../lib/types/employee";
import { monthKeyFromDate } from "../../../lib/constants/months";
import { formatLbp } from "../../../lib/format";
import { useAvailableMonths } from "../../../lib/hooks/use-available-months";
import { shrinkPhoto } from "../../../lib/images/shrink-photo";
import { stationLabel, type StationFilter } from "../../../lib/constants/stations";
import { ReceiptLink } from "../../_components/receipt-link";
import { StationOptions } from "../../_components/station-options";

type CustomerOption = { id: string; customerNumber: string; fullName: string; isMonitor?: boolean };
type UnpaidBill = { monthKey: string; amount: number; remainingAmount: number };

function todayKey() {
  const now = new Date();
  return `${monthKeyFromDate(now)}-${String(now.getDate()).padStart(2, "0")}`;
}

/** Same size as the server keeps (lib/receipts/receipt-image), so the receipt is only made lighter to send. */
const RECEIPT_PHOTO_SHRINK = { maxEdge: 1600, quality: 0.85, targetBytes: 600 * 1024 };

export default function EmployeePaymentsPage() {
  const router = useRouter();
  const [selectedCustomerId, setSelectedCustomerId] = useState("");
  const [customerSearch, setCustomerSearch] = useState("");
  const months = useAvailableMonths();
  const [amount, setAmount] = useState("");
  const [receivedOn, setReceivedOn] = useState(todayKey);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [receiptInputKey, setReceiptInputKey] = useState(0);
  // Identifies this entry until it is saved, so sending it again cannot record it twice.
  // Refs, not state: a second click must see them before the page is drawn again.
  const requestId = useRef("");
  const isSaving = useRef(false);
  const [isUploading, setIsUploading] = useState(false);
  const [payments, setPayments] = useState<EmployeePayment[]>([]);
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [account, setAccount] = useState<{
    customerId: string;
    unpaidBills: UnpaidBill[];
    advance: number;
  } | null>(null);
  const [reloadCount, setReloadCount] = useState(0);
  const [search, setSearch] = useState("");
  const [regionFilter, setRegionFilter] = useState<"all" | EmployeeRegion>("all");
  const [monthFilter, setMonthFilter] = useState<"all" | string>("all");
  const [message, setMessage] = useState("");

  useEffect(() => {
    fetch("/api/customers?region=all")
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to load customers.");
        const payload = (await response.json()) as { customers: CustomerOption[] };
        setCustomers((payload.customers ?? []).filter((customer) => !customer.isMonitor));
      })
      .catch(() => setMessage("The customer list could not be loaded. Reload the page."));
  }, []);

  // What the chosen customer still owes, read again after each payment.
  useEffect(() => {
    setAccount(null);
    if (!selectedCustomerId) return;
    let cancelled = false;
    fetch(`/api/customers/${selectedCustomerId}`)
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to load the customer's bills.");
        const payload = (await response.json()) as {
          bills: UnpaidBill[];
          payments: Array<{ amount: number; isAdvance: boolean }>;
        };
        if (cancelled) return;
        setAccount({
          customerId: selectedCustomerId,
          unpaidBills: payload.bills
            .filter((bill) => bill.remainingAmount > 0)
            .sort((a, b) => a.monthKey.localeCompare(b.monthKey)),
          advance: payload.payments.reduce((sum, p) => (p.isAdvance ? sum + p.amount : sum), 0)
        });
      })
      .catch(() => {
        if (!cancelled) setMessage("This customer's bills could not be loaded. Choose the customer again.");
      });
    return () => {
      cancelled = true;
    };
  }, [selectedCustomerId, reloadCount]);

  useEffect(() => {
    const params = new URLSearchParams();
    if (regionFilter !== "all") params.set("region", regionFilter);
    if (monthFilter !== "all") params.set("month", monthFilter);
    fetch(`/api/payments?${params.toString()}`)
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to load payments.");
        const payload = (await response.json()) as { payments: EmployeePayment[] };
        setPayments(payload.payments ?? []);
      })
      .catch(() => setPayments([]));
  }, [monthFilter, regionFilter, reloadCount]);

  const customerOptions = useMemo(() => {
    const wanted = customerSearch.trim().toLowerCase();
    return customers.filter(
      (customer) =>
        !wanted ||
        customer.id === selectedCustomerId ||
        `${customer.fullName} ${customer.customerNumber}`.toLowerCase().includes(wanted)
    );
  }, [customers, customerSearch, selectedCustomerId]);

  // Same order as record_customer_payment(): oldest bill first, the rest is an advance.
  const preview = useMemo(() => {
    let left = Math.max(0, Number(amount) || 0);
    const rows = (account?.unpaidBills ?? []).map((bill) => {
      const pays = Math.min(left, bill.remainingAmount);
      left -= pays;
      return { ...bill, pays, stillOwed: bill.remainingAmount - pays };
    });
    return { rows, extra: left };
  }, [account, amount]);
  const totalOwed = preview.rows.reduce((sum, row) => sum + row.remainingAmount, 0);
  const totalPays = preview.rows.reduce((sum, row) => sum + row.pays, 0);

  const filteredPayments = useMemo(
    () =>
      payments.filter((payment) => {
        if (regionFilter !== "all" && payment.region !== regionFilter) return false;
        if (monthFilter !== "all" && !payment.date.startsWith(monthFilter)) return false;
        if (
          search &&
          !`${payment.customerName} ${payment.receipt}`.toLowerCase().includes(search.toLowerCase())
        ) {
          return false;
        }
        return true;
      }),
    [payments, regionFilter, monthFilter, search]
  );

  async function handleRecordPayment() {
    if (!account || account.customerId !== selectedCustomerId) {
      setMessage(selectedCustomerId ? "Wait for the customer's bills to load." : "Please choose a customer.");
      return;
    }
    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setMessage("Payment amount must be greater than 0.");
      return;
    }
    if (!receivedOn) {
      setMessage("Please enter the day the money was received.");
      return;
    }
    if (!receiptFile) {
      setMessage("Please upload a receipt image.");
      return;
    }
    if (isSaving.current) return;
    isSaving.current = true;
    if (!requestId.current) requestId.current = crypto.randomUUID();
    setIsUploading(true);
    setMessage("");
    try {
      const uploadForm = new FormData();
      // A phone photo is several megabytes, more than one request may carry: it is
      // shrunk on the device first. A file the browser cannot open goes as it is.
      let receiptToSend: Blob = receiptFile;
      try {
        receiptToSend = (await shrinkPhoto(receiptFile, RECEIPT_PHOTO_SHRINK)).blob;
      } catch {
        receiptToSend = receiptFile;
      }
      uploadForm.append(
        "file",
        receiptToSend,
        receiptToSend === receiptFile ? receiptFile.name : "receipt.jpg"
      );
      const uploadResponse = await fetch("/api/receipt/upload", { method: "POST", body: uploadForm });
      const uploadPayload = (await uploadResponse.json()) as { url?: string; error?: string };
      if (!uploadResponse.ok || !uploadPayload.url) {
        setMessage(uploadPayload.error ?? "Failed to upload receipt image.");
        return;
      }

      const response = await fetch("/api/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: requestId.current,
          customerId: selectedCustomerId,
          amount: parsedAmount,
          receivedOn,
          receiptImageUrl: uploadPayload.url
        })
      });
      const payload = (await response.json()) as {
        error?: string;
        result?: { applied: Array<{ monthKey: string; remaining: number }>; advance: number };
      };
      if (!response.ok) {
        setMessage(payload.error ?? "Failed to record payment.");
        setReloadCount((count) => count + 1);
        return;
      }
      const parts = (payload.result?.applied ?? []).map((bill) =>
        bill.remaining > 0
          ? `${bill.monthKey} still owes ${formatLbp(bill.remaining)}`
          : `${bill.monthKey} is fully paid`
      );
      const advance = Number(payload.result?.advance ?? 0);
      if (advance > 0) parts.push(`${formatLbp(advance)} is kept for the next bill`);
      setMessage(`Payment recorded: ${parts.join(", ")}.`);
      setAmount("");
      setReceiptFile(null);
      setReceiptInputKey((key) => key + 1);
      requestId.current = "";
      setReloadCount((count) => count + 1);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unknown payment error.");
    } finally {
      isSaving.current = false;
      setIsUploading(false);
    }
  }

  function handlePrintPaymentPdf(paymentId: string) {
    setMessage(`Bill PDF generation is not wired yet for payment ${paymentId}.`);
  }

  function openCustomerFromPayment(customerId: string) {
    if (!customerId) return;
    router.push(`/employee/customers/${customerId}`);
  }

  return (
    <AppShell
      title="Payments"
      subtitle="Record any amount a customer pays, in full or in parts"
      navItems={employeeNavItems}
    >
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Record Payment</h3>
        <div className="filters-grid">
          <label htmlFor="payment-customer-search">
            Find customer
            <input
              id="payment-customer-search"
              value={customerSearch}
              onChange={(e) => setCustomerSearch(e.target.value)}
              placeholder="Name or number..."
            />
          </label>
          <label htmlFor="payment-customer">
            Customer
            <select
              id="payment-customer"
              value={selectedCustomerId}
              disabled={isUploading}
              onChange={(e) => {
                setSelectedCustomerId(e.target.value);
                requestId.current = "";
                setMessage("");
              }}
            >
              <option value="">Choose a customer</option>
              {customerOptions.map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customer.fullName} ({customer.customerNumber})
                </option>
              ))}
            </select>
          </label>
          <label htmlFor="payment-amount">
            Amount received (LBP)
            <input
              id="payment-amount"
              type="number"
              value={amount}
              disabled={isUploading}
              onChange={(e) => {
                setAmount(e.target.value);
                requestId.current = "";
              }}
              placeholder="Any amount"
            />
          </label>
          <label htmlFor="payment-received-on">
            Received on
            <input
              id="payment-received-on"
              type="date"
              value={receivedOn}
              max={todayKey()}
              disabled={isUploading}
              onChange={(e) => setReceivedOn(e.target.value)}
            />
          </label>
        </div>
        <p className="muted" style={{ marginTop: 8, marginBottom: 8 }}>
          Enter each payment when you receive it, even if it is only a part. It pays the oldest bills first,
          and anything extra is kept for the next bill.
        </p>
        {selectedCustomerId && !account ? <p className="muted">Loading bills...</p> : null}
        {account ? (
          <div className="table-wrap" style={{ marginBottom: 12 }}>
            <table>
              <thead>
                <tr>
                  <th>Unpaid bill</th>
                  <th>Bill amount</th>
                  <th>Paid before</th>
                  <th>Still owed</th>
                  <th>This payment</th>
                  <th>Left after</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row) => (
                  <tr key={row.monthKey}>
                    <td>{row.monthKey}</td>
                    <td>{formatLbp(row.amount)}</td>
                    <td>{formatLbp(row.amount - row.remainingAmount)}</td>
                    <td>{formatLbp(row.remainingAmount)}</td>
                    <td>{row.pays > 0 ? formatLbp(row.pays) : "-"}</td>
                    <td>{formatLbp(row.stillOwed)}</td>
                  </tr>
                ))}
                {preview.rows.length > 0 ? (
                  <tr>
                    <td colSpan={3}>
                      <strong>Total</strong>
                    </td>
                    <td>
                      <strong>{formatLbp(totalOwed)}</strong>
                    </td>
                    <td>
                      <strong>{totalPays > 0 ? formatLbp(totalPays) : "-"}</strong>
                    </td>
                    <td>
                      <strong>{formatLbp(totalOwed - totalPays)}</strong>
                    </td>
                  </tr>
                ) : (
                  <tr>
                    <td colSpan={6} className="muted">
                      This customer owes nothing.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        ) : null}
        {account && account.advance > 0 ? (
          <p>Already kept for the next bill: {formatLbp(account.advance)}</p>
        ) : null}
        {account && preview.extra > 0 ? (
          <p>
            <strong>{formatLbp(preview.extra)} more than owed</strong>: it will be kept for the next bill.
          </p>
        ) : null}
        <label htmlFor="payment-receipt">
          Receipt image
          <input
            key={receiptInputKey}
            id="payment-receipt"
            type="file"
            accept="image/*"
            onChange={(e) => setReceiptFile(e.target.files?.[0] ?? null)}
          />
        </label>
        {receiptFile ? <p>Selected: {receiptFile.name}</p> : null}
        <div className="card-actions-right">
          <button type="button" onClick={handleRecordPayment} disabled={isUploading}>
            {isUploading ? "Uploading..." : "Record Payment"}
          </button>
        </div>
        {message ? <p className="muted">{message}</p> : null}
      </div>

      <div className="card">
        <div className="filters-grid">
          <label htmlFor="payments-search">
            Search
            <input
              id="payments-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Customer or receipt..."
            />
          </label>
          <label htmlFor="payments-region-filter">
            Region
            <select
              id="payments-region-filter"
              value={regionFilter}
              onChange={(e) => setRegionFilter(e.target.value as StationFilter)}
            >
              <option value="all">All</option>
              <StationOptions />
            </select>
          </label>
          <label htmlFor="payments-month-filter">
            Month
            <select
              id="payments-month-filter"
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
            >
              <option value="all">All</option>
              {months.map((month) => (
                <option key={month} value={month}>
                  {month}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <div className="card">
        <h3>Recent Payments</h3>
        <table>
          <thead>
            <tr>
              <th>For</th>
              <th>Received on</th>
              <th>Customer</th>
              <th>Region</th>
              <th>Amount</th>
              <th>Receipt</th>
              <th>Print Bill</th>
            </tr>
          </thead>
          <tbody>
            {filteredPayments.map((p) => (
              <tr key={p.id} className="clickable-row" onClick={() => openCustomerFromPayment(p.customerId)}>
                <td>{p.isAdvance ? "Next bill (advance)" : p.date.slice(0, 7)}</td>
                <td>{p.receivedOn || "-"}</td>
                <td>{p.customerName}</td>
                <td>{stationLabel(p.region)}</td>
                <td>{formatLbp(p.amount)}</td>
                <td>
                  <ReceiptLink receipt={p.receipt} />
                </td>
                <td>
                  <button
                    type="button"
                    className="export-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      handlePrintPaymentPdf(p.id);
                    }}
                  >
                    Print Bill
                  </button>
                </td>
              </tr>
            ))}
            {filteredPayments.length === 0 && (
              <tr>
                <td colSpan={7} className="muted">
                  No payments match current filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </AppShell>
  );
}
