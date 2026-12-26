"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { AppShell } from "../../_components/app-shell";
import { employeeNavItems } from "../../_components/role-nav";
import { CURRENT_MONTH_KEY } from "../../../lib/constants/months";
import { formatNumber } from "../../../lib/format";
import { useAvailableMonths } from "../../../lib/hooks/use-available-months";
import { stationLabel, type StationCode, type StationFilter } from "../../../lib/constants/stations";
import { StationOptions } from "../../_components/station-options";

type QrCollectionLog = {
  id: string;
  customerId: string;
  customerNumber: string;
  customerName: string;
  region: StationCode;
  monthKey: string;
  collectedAmount: number;
  expectedAmount?: number | null;
  currency?: "LBP" | "USD";
  status?: "pending_employee_validation" | "validated_by_employee";
  billScanImageName?: string;
  employeeReceiptImageName?: string;
  validatedByEmployeeAt?: string;
  modificationReason?: string;
  modifiedByEmployee?: boolean;
  originalCustomerNumber?: string;
  originalCollectedAmount?: number;
  originalMonthKey?: string;
  scannedAt: string;
};

type ValidationAnswer = {
  error?: string;
  recordedAmountLbp?: number;
  collectedAmount?: number;
  currency?: "LBP" | "USD";
  usdRate?: number | null;
};

/** What the confirmation took off the bill, in words. Dollars show their conversion. */
function describeRecordedPayment(answer: ValidationAnswer): string {
  if (typeof answer.recordedAmountLbp !== "number") return "Payment recorded.";
  const lbp = `${formatNumber(answer.recordedAmountLbp)} LBP`;
  if (answer.currency === "USD" && typeof answer.collectedAmount === "number" && answer.usdRate) {
    return `Payment recorded: ${lbp} (${formatNumber(answer.collectedAmount)} USD at ${formatNumber(answer.usdRate)}).`;
  }
  return `Payment recorded: ${lbp}.`;
}

export default function EmployeeReviewQrPage() {
  const [logs, setLogs] = useState<QrCollectionLog[]>([]);
  const [regionFilter, setRegionFilter] = useState<StationFilter>("all");
  const [monthFilter, setMonthFilter] = useState<"all" | string>("all");
  const months = useAvailableMonths();
  const [search, setSearch] = useState("");
  const [message, setMessage] = useState("");
  const [selectedLog, setSelectedLog] = useState<QrCollectionLog | null>(null);
  const [modifyMode, setModifyMode] = useState(false);
  const [editCustomerNumber, setEditCustomerNumber] = useState("");
  const [editMonthKey, setEditMonthKey] = useState(CURRENT_MONTH_KEY);
  const [editCollectedAmount, setEditCollectedAmount] = useState("");
  const [editCurrency, setEditCurrency] = useState<"LBP" | "USD">("LBP");
  const [modificationReason, setModificationReason] = useState("");

  useEffect(() => {
    fetch("/api/qr-collections?status=pending_employee_validation")
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to load QR logs.");
        const payload = (await response.json()) as { logs: QrCollectionLog[] };
        setLogs(payload.logs ?? []);
      })
      .catch(() => setLogs([]));
  }, []);

  const filteredLogs = useMemo(
    () =>
      logs.filter((log) => {
        if (log.status === "validated_by_employee") return false;
        if (regionFilter !== "all" && log.region !== regionFilter) return false;
        if (monthFilter !== "all" && log.monthKey !== monthFilter) return false;
        if (
          search &&
          !`${log.customerName} ${log.customerNumber}`.toLowerCase().includes(search.toLowerCase())
        ) {
          return false;
        }
        return true;
      }),
    [logs, monthFilter, regionFilter, search]
  );

  async function validateCashHandover(log: QrCollectionLog) {
    const receiptName = log.employeeReceiptImageName;
    if (!receiptName) {
      setMessage("Receipt image is missing from collector scan.");
      return;
    }
    try {
      const response = await fetch(`/api/qr-collections/${log.id}/validate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      });
      const payload = (await response.json()) as ValidationAnswer;
      if (!response.ok) {
        setMessage(payload.error ?? "Failed to validate cash handover.");
        return;
      }
      setLogs((prev) => prev.filter((item) => item.id !== log.id));
      setMessage(`Cash validated for ${log.customerName}. ${describeRecordedPayment(payload)}`);
      closeDetailsModal();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unknown validation error.");
    }
  }

  async function validateWithModifications(log: QrCollectionLog) {
    const receiptName = log.employeeReceiptImageName;
    if (!receiptName) {
      setMessage("Receipt image is missing from collector scan.");
      return;
    }
    const parsedAmount = Number(editCollectedAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setMessage("Collected amount must be greater than 0.");
      return;
    }
    if (!modificationReason.trim()) {
      setMessage("Reason of modification is required.");
      return;
    }
    try {
      const response = await fetch(`/api/qr-collections/${log.id}/validate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customerNumber: editCustomerNumber.trim() || log.customerNumber,
          monthKey: editMonthKey,
          collectedAmount: parsedAmount,
          currency: editCurrency,
          modificationReason: modificationReason.trim()
        })
      });
      const payload = (await response.json()) as ValidationAnswer;
      if (!response.ok) {
        setMessage(payload.error ?? "Failed to validate modifications.");
        return;
      }
      setLogs((prev) => prev.filter((item) => item.id !== log.id));
      setModifyMode(false);
      setMessage(`Modifications validated for ${log.customerName}. ${describeRecordedPayment(payload)}`);
      closeDetailsModal();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unknown validation error.");
    }
  }

  function closeDetailsModal() {
    setSelectedLog(null);
    setModifyMode(false);
    setModificationReason("");
  }

  useEffect(() => {
    if (!selectedLog) return;
    setEditCustomerNumber(selectedLog.customerNumber);
    setEditMonthKey(selectedLog.monthKey);
    setEditCollectedAmount(String(selectedLog.collectedAmount));
    setEditCurrency(selectedLog.currency ?? "LBP");
    setModificationReason(selectedLog.modificationReason ?? "");
  }, [selectedLog]);

  return (
    <AppShell
      title="Review QR"
      subtitle="Verify house-collection scans before cash handover reconciliation"
      navItems={employeeNavItems}
    >
      <div className="card">
        <div className="filters-grid filters-grid-pro">
          <label htmlFor="review-qr-search">
            Search
            <input
              id="review-qr-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Name or customer number..."
            />
          </label>
          <label htmlFor="review-qr-region">
            Region
            <select
              id="review-qr-region"
              value={regionFilter}
              onChange={(e) => setRegionFilter(e.target.value as StationFilter)}
            >
              <option value="all">All</option>
              <StationOptions />
            </select>
          </label>
          <label htmlFor="review-qr-month">
            Month
            <select id="review-qr-month" value={monthFilter} onChange={(e) => setMonthFilter(e.target.value)}>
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
        <h3 style={{ marginTop: 0 }}>Collected QR Logs</h3>
        {message ? <p className="muted">{message}</p> : null}
        <table>
          <thead>
            <tr>
              <th>Scanned At</th>
              <th>Customer</th>
              <th>Bill Month</th>
              <th>المطلوب — Bill</th>
              <th>المحصّل — Collected</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {filteredLogs.map((log) => {
              const short = log.expectedAmount != null && log.collectedAmount < log.expectedAmount;
              return (
                <tr key={log.id} className="clickable-row" onClick={() => setSelectedLog(log)}>
                  <td>{new Date(log.scannedAt).toLocaleString()}</td>
                  <td>{log.customerName}</td>
                  <td>{log.monthKey}</td>
                  <td>
                    {log.expectedAmount != null
                      ? `${formatNumber(log.expectedAmount)} ${log.currency ?? "LBP"}`
                      : "—"}
                  </td>
                  <td style={short ? { color: "var(--warning)", fontWeight: 600 } : undefined}>
                    {formatNumber(log.collectedAmount)} {log.currency ?? "LBP"}
                    {short ? " (partial)" : ""}
                  </td>
                  <td>
                    {log.status === "validated_by_employee"
                      ? "Validated by employee"
                      : "Pending employee validation"}
                  </td>
                </tr>
              );
            })}
            {filteredLogs.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  No QR collection logs yet. Record a payment first to seed scan logs.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {selectedLog && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="QR log details">
          <div className="modal-card">
            <div className="row-between">
              <h3 style={{ margin: 0 }}>QR Collection Details</h3>
              <button type="button" className="danger-btn" onClick={closeDetailsModal}>
                Close
              </button>
            </div>
            <div className="info-grid" style={{ marginTop: 12 }}>
              <div>
                <p className="muted">Scanned At</p>
                <p>{new Date(selectedLog.scannedAt).toLocaleString()}</p>
              </div>
              <div>
                <p className="muted">Customer</p>
                <p>{selectedLog.customerName}</p>
              </div>
              <div>
                <p className="muted">Number</p>
                <p>{selectedLog.customerNumber}</p>
              </div>
              <div>
                <p className="muted">Region</p>
                <p>{stationLabel(selectedLog.region)}</p>
              </div>
              <div>
                <p className="muted">Bill Month</p>
                <p>{selectedLog.monthKey}</p>
              </div>
              <div>
                <p className="muted">المطلوب — Bill amount</p>
                <p>
                  {selectedLog.expectedAmount != null
                    ? `${formatNumber(selectedLog.expectedAmount)} ${selectedLog.currency ?? "LBP"}`
                    : "—"}
                </p>
              </div>
              <div>
                <p className="muted">المحصّل — Collected</p>
                <p>
                  {formatNumber(selectedLog.collectedAmount)} {selectedLog.currency ?? "LBP"}
                  {selectedLog.currency !== "USD" &&
                  selectedLog.expectedAmount != null &&
                  selectedLog.collectedAmount < selectedLog.expectedAmount ? (
                    <span style={{ color: "var(--warning)" }}> — دفعة جزئية (partial)</span>
                  ) : null}
                </p>
                {selectedLog.currency === "USD" ? (
                  <p className="muted" style={{ marginTop: 4 }}>
                    Dollars are converted to LBP at this month&apos;s saved dollar rate when you confirm.
                  </p>
                ) : null}
              </div>
              <div>
                <p className="muted">Bill Scan</p>
                <p>{selectedLog.billScanImageName ?? "-"}</p>
              </div>
              <div>
                <p className="muted">Status</p>
                <p>
                  {selectedLog.status === "validated_by_employee"
                    ? "Validated by employee"
                    : "Pending employee validation"}
                </p>
              </div>
            </div>
            <div style={{ marginTop: 12 }}>
              <p className="muted" style={{ marginBottom: 4 }}>
                Receipt image (read-only)
              </p>
              <p style={{ marginTop: 0 }}>{selectedLog.employeeReceiptImageName ?? "-"}</p>
            </div>
            {selectedLog.status !== "validated_by_employee" && (
              <>
                <div className="card-actions-right" style={{ marginTop: 12 }}>
                  <button type="button" className="show-all-btn" onClick={() => setModifyMode((v) => !v)}>
                    {modifyMode ? "Cancel Modify" : "Modify"}
                  </button>
                </div>
                {modifyMode && (
                  <div className="card" style={{ marginTop: 12 }}>
                    <h4 style={{ marginTop: 0 }}>Modify before validation</h4>
                    <div className="filters-grid">
                      <label>
                        Customer number
                        <input
                          value={editCustomerNumber}
                          onChange={(e) => setEditCustomerNumber(e.target.value)}
                        />
                      </label>
                      <label>
                        Bill month
                        <select value={editMonthKey} onChange={(e) => setEditMonthKey(e.target.value)}>
                          {months.map((month) => (
                            <option key={month} value={month}>
                              {month}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Collected amount
                        <input
                          type="number"
                          value={editCollectedAmount}
                          onChange={(e) => setEditCollectedAmount(e.target.value)}
                        />
                      </label>
                      <label>
                        Currency
                        <select
                          value={editCurrency}
                          onChange={(e) => setEditCurrency(e.target.value as "LBP" | "USD")}
                        >
                          <option value="LBP">LBP</option>
                          <option value="USD">USD</option>
                        </select>
                      </label>
                    </div>
                    <label>
                      Reason of modification
                      <input
                        value={modificationReason}
                        onChange={(e) => setModificationReason(e.target.value)}
                        placeholder="Required reason for manager audit"
                      />
                    </label>
                  </div>
                )}
              </>
            )}
            <div className="card-actions-right" style={{ marginTop: 12 }}>
              <Link
                href={`/employee/customers/${selectedLog.customerId}`}
                className="action-link-btn"
                style={{ marginRight: 10 }}
              >
                Open Customer
              </Link>{" "}
              {selectedLog.status === "validated_by_employee" ? (
                <button type="button" disabled>
                  Done
                </button>
              ) : modifyMode ? (
                <button
                  type="button"
                  className="success-btn"
                  onClick={() => validateWithModifications(selectedLog)}
                >
                  توثيق مع تعديل — Validate with changes
                </button>
              ) : (
                <button
                  type="button"
                  className="success-btn"
                  onClick={() => validateCashHandover(selectedLog)}
                >
                  توثيق — Validate
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
