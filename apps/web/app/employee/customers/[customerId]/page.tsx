"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { AppShell } from "../../../_components/app-shell";
import { ReceiptLink } from "../../../_components/receipt-link";
import { employeeNavItems } from "../../../_components/role-nav";
import { SimilarValueGuard } from "../../../_components/similar-value-guard";
import { formatLbp } from "../../../../lib/format";
import { stationLabel, type StationCode } from "../../../../lib/constants/stations";
type Props = { params: { customerId: string } };

export default function EmployeeCustomerDetailsPage({ params }: Props) {
  const [payload, setPayload] = useState<{
    customer: {
      id: string;
      customerNumber: string;
      fullName: string;
      phone: string;
      boxNumber: string;
      building: string;
      region: StationCode;
      billingType: "metered" | "fixed-monthly" | "free";
      status: string;
      isMonitor?: boolean;
      linkedCustomers?: Array<{ id: string; fullName: string; customerNumber: string }>;
    };
    bills: Array<{
      id: string;
      monthKey: string;
      previousCounter: number;
      newCounter: number;
      consumptionKwh: number;
      amount: number;
      remainingAmount: number;
      status: string;
      counterImageUrl: string | null;
    }>;
    payments: Array<{
      id: string;
      amount: number;
      paymentDate: string;
      receivedOn: string;
      isAdvance: boolean;
      receiptRef: string;
    }>;
  } | null>(null);
  const [fullName, setFullName] = useState("");
  const [customerNumber, setCustomerNumber] = useState("");
  const [boxNumber, setBoxNumber] = useState("");
  const [building, setBuilding] = useState("");
  const [allCustomers, setAllCustomers] = useState<
    Array<{
      id: string;
      fullName: string;
      customerNumber: string;
      boxNumber?: string;
      building?: string;
      isMonitor?: boolean;
    }>
  >([]);
  const [boxMode, setBoxMode] = useState<"existing" | "new">("existing");
  const [buildingMode, setBuildingMode] = useState<"existing" | "new">("existing");
  const [isEditing, setIsEditing] = useState(false);
  const [message, setMessage] = useState("");
  const [selectedBillId, setSelectedBillId] = useState<string | null>(null);
  const [imageModalSrc, setImageModalSrc] = useState("");

  function toImageHref(value?: string | null) {
    const raw = String(value ?? "").trim();
    if (raw.startsWith("data:image/")) return raw;
    if (raw.startsWith("http://") || raw.startsWith("https://") || raw.startsWith("/")) return raw;
    return "";
  }
  const [selectedPaymentId, setSelectedPaymentId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [boxNameBlocking, setBoxNameBlocking] = useState(false);
  const [buildingNameBlocking, setBuildingNameBlocking] = useState(false);

  useEffect(() => {
    fetch("/api/customers?region=all")
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to load box/building options.");
        const p = (await response.json()) as {
          customers: Array<{
            id: string;
            fullName: string;
            customerNumber: string;
            boxNumber?: string;
            building?: string;
            isMonitor?: boolean;
          }>;
        };
        setAllCustomers(p.customers ?? []);
      })
      .catch(() => setAllCustomers([]));
  }, []);

  useEffect(() => {
    fetch(`/api/customers/${params.customerId}`)
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to load customer details.");
        const p = (await response.json()) as typeof payload;
        setPayload(p);
        if (p?.customer) {
          setFullName(p.customer.fullName ?? "");
          setCustomerNumber(p.customer.customerNumber ?? "");
          setBoxNumber(p.customer.boxNumber ?? "");
          setBuilding(p.customer.building ?? "");
        }
      })
      .catch(() => setPayload(null))
      .finally(() => setLoading(false));
  }, [params.customerId]);

  const customer = useMemo(() => payload?.customer, [payload]);
  const bills = useMemo(() => payload?.bills ?? [], [payload]);
  const payments = useMemo(() => payload?.payments ?? [], [payload]);
  const selectedBill = useMemo(
    () => bills.find((bill) => bill.id === selectedBillId) ?? null,
    [bills, selectedBillId]
  );
  const selectedPayment = useMemo(
    () => payments.find((payment) => payment.id === selectedPaymentId) ?? null,
    [payments, selectedPaymentId]
  );
  const boxOptions = useMemo(
    () => Array.from(new Set(allCustomers.map((c) => String(c.boxNumber ?? "").trim()).filter(Boolean))),
    [allCustomers]
  );
  const buildingOptions = useMemo(
    () => Array.from(new Set(allCustomers.map((c) => String(c.building ?? "").trim()).filter(Boolean))),
    [allCustomers]
  );
  if (loading) {
    return (
      <AppShell title="Loading..." navItems={employeeNavItems}>
        <p className="muted">Loading customer details...</p>
      </AppShell>
    );
  }

  if (!customer) {
    return (
      <AppShell
        title="Customer Not Found"
        subtitle={`No customer data for ${params.customerId}`}
        navItems={employeeNavItems}
      >
        <Link href="/employee/customers" className="back-link">
          ← Back to Customers
        </Link>
      </AppShell>
    );
  }

  async function saveBasicInfo() {
    setMessage("");
    if (boxNameBlocking || buildingNameBlocking) {
      setMessage("Confirm the new box/building name above before saving.");
      return;
    }
    // Employees can only edit phone/boxNumber/building/status (enforced server-side too) --
    // name, customer number, and monitor linkage are manager-only, so those are never sent
    // here even though earlier code used to include them unconditionally and get rejected.
    const response = await fetch(`/api/customers/${params.customerId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        section: "customer",
        boxNumber,
        building
      })
    });
    const res = (await response.json()) as { error?: string };
    if (!response.ok) {
      setMessage(res.error ?? "Failed to save changes.");
      return;
    }
    setPayload((prev) =>
      prev
        ? {
            ...prev,
            customer: {
              ...prev.customer,
              boxNumber,
              building
            }
          }
        : prev
    );
    setIsEditing(false);
    setMessage("Saved.");
  }

  return (
    <AppShell
      title={customer.fullName}
      subtitle={`${customer.isMonitor ? "Monitor" : "Customer"} #${customer.customerNumber}`}
      navItems={employeeNavItems}
      activeHref={customer.isMonitor ? "/employee/monitors" : "/employee/customers"}
    >
      <Link href={customer.isMonitor ? "/employee/monitors" : "/employee/customers"} className="back-link">
        ← Back to {customer.isMonitor ? "Monitors" : "Customers"}
      </Link>
      <div className="card">
        {isEditing ? (
          <div className="filters-grid filters-grid-pro">
            <label>
              Name
              <input value={fullName} readOnly disabled />
              <p className="muted" style={{ margin: "4px 0 0" }}>
                Name is manager-only — edit under Manager → Customers.
              </p>
            </label>
            <label>
              Number
              <input value={customerNumber} readOnly disabled />
            </label>
            {customer.isMonitor ? (
              <label>
                Linked To
                <input
                  value={
                    customer.linkedCustomers?.length
                      ? customer.linkedCustomers.map((c) => `${c.fullName} (${c.customerNumber})`).join(", ")
                      : "Missing link"
                  }
                  readOnly
                  disabled
                />
                <p className="muted" style={{ margin: "4px 0 0" }}>
                  Monitor linkage is manager-only — edit under Manager → Customers.
                </p>
              </label>
            ) : null}
            <label>
              Box
              {boxMode === "existing" ? (
                <select value={boxNumber} onChange={(e) => setBoxNumber(e.target.value)}>
                  <option value="">Select existing box</option>
                  {boxOptions.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  value={boxNumber}
                  onChange={(e) => setBoxNumber(e.target.value)}
                  placeholder="New box"
                />
              )}
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setBoxMode((m) => (m === "existing" ? "new" : "existing"));
                  setBoxNumber("");
                  setBoxNameBlocking(false);
                }}
              >
                {boxMode === "existing" ? "Add New Box" : "Use Existing Box"}
              </button>
              {boxMode === "new" ? (
                <SimilarValueGuard
                  label="box"
                  value={boxNumber}
                  candidates={boxOptions}
                  onUseExisting={(existing) => {
                    setBoxNumber(existing);
                    setBoxMode("existing");
                    setBoxNameBlocking(false);
                  }}
                  onBlockingChange={setBoxNameBlocking}
                />
              ) : null}
            </label>
            <label>
              Building
              {buildingMode === "existing" ? (
                <select value={building} onChange={(e) => setBuilding(e.target.value)}>
                  <option value="">Select existing building</option>
                  {buildingOptions.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  value={building}
                  onChange={(e) => setBuilding(e.target.value)}
                  placeholder="New building"
                />
              )}
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setBuildingMode((m) => (m === "existing" ? "new" : "existing"));
                  setBuilding("");
                  setBuildingNameBlocking(false);
                }}
              >
                {buildingMode === "existing" ? "Add New Building" : "Use Existing Building"}
              </button>
              {buildingMode === "new" ? (
                <SimilarValueGuard
                  label="building"
                  value={building}
                  candidates={buildingOptions}
                  onUseExisting={(existing) => {
                    setBuilding(existing);
                    setBuildingMode("existing");
                    setBuildingNameBlocking(false);
                  }}
                  onBlockingChange={setBuildingNameBlocking}
                />
              ) : null}
            </label>
          </div>
        ) : (
          <div className="info-grid">
            <div>
              <p className="muted">Name</p>
              <p>{customer.fullName}</p>
            </div>
            <div>
              <p className="muted">Number</p>
              <p>{customer.customerNumber}</p>
            </div>
            {customer.isMonitor ? (
              <div>
                <p className="muted">Linked To</p>
                <p>
                  {customer.linkedCustomers?.length
                    ? customer.linkedCustomers.map((c) => `${c.fullName} (${c.customerNumber})`).join(", ")
                    : "Missing link"}
                </p>
              </div>
            ) : null}
            <div>
              <p className="muted">Phone</p>
              <p>{customer.phone || "-"}</p>
            </div>
            <div>
              <p className="muted">Region</p>
              <p>{stationLabel(customer.region)}</p>
            </div>
            <div>
              <p className="muted">Billing Type</p>
              <p>{customer.billingType}</p>
            </div>
            <div>
              <p className="muted">Status</p>
              <p>{customer.status}</p>
            </div>
            <div>
              <p className="muted">Box</p>
              <p>{customer.boxNumber || "-"}</p>
            </div>
            <div>
              <p className="muted">Building</p>
              <p>{customer.building || "-"}</p>
            </div>
          </div>
        )}
        {message ? <p className="muted">{message}</p> : null}
        <div className="card-actions-right">
          {isEditing ? (
            <>
              <button type="button" className="danger-btn" onClick={() => setIsEditing(false)}>
                Cancel
              </button>{" "}
              <button
                type="button"
                className="success-btn"
                onClick={saveBasicInfo}
                disabled={boxNameBlocking || buildingNameBlocking}
                title={
                  boxNameBlocking || buildingNameBlocking
                    ? "Confirm the new box/building name above first"
                    : undefined
                }
              >
                Save
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setIsEditing(true)}>
              Edit Basic Info
            </button>
          )}
        </div>
      </div>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Previous Bills</h3>
        {bills.length === 0 ? (
          <p className="muted">No bills found for this customer.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Month</th>
                  <th>Prev Counter</th>
                  <th>New Counter</th>
                  <th>kWh</th>
                  <th>Amount</th>
                  <th>Paid so far</th>
                  <th>Remaining</th>
                  <th>Status</th>
                  <th>Counter photo</th>
                </tr>
              </thead>
              <tbody>
                {bills.map((bill) => {
                  const href = toImageHref(bill.counterImageUrl);
                  return (
                    <tr
                      key={bill.id}
                      onClick={() => setSelectedBillId(bill.id)}
                      style={{ cursor: "pointer" }}
                      title="Click to view details"
                    >
                      <td>{bill.monthKey}</td>
                      <td>{bill.previousCounter}</td>
                      <td>{bill.newCounter}</td>
                      <td>{bill.consumptionKwh}</td>
                      <td>{formatLbp(bill.amount)}</td>
                      <td>{formatLbp(bill.amount - bill.remainingAmount)}</td>
                      <td>{formatLbp(bill.remainingAmount)}</td>
                      <td>{bill.status}</td>
                      <td onClick={(e) => e.stopPropagation()}>
                        {href ? (
                          <img
                            src={href}
                            alt={`Counter ${bill.monthKey}`}
                            title="Click to enlarge"
                            onClick={() => setImageModalSrc(href)}
                            style={{
                              width: 56,
                              height: "auto",
                              borderRadius: 4,
                              border: "1px solid #d1d5db",
                              cursor: "pointer"
                            }}
                          />
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Previous Receipts / Payments</h3>
        {payments.length === 0 ? (
          <p className="muted">No payments found for this customer.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>For</th>
                  <th>Received on</th>
                  <th>Amount</th>
                  <th>Receipt Ref</th>
                </tr>
              </thead>
              <tbody>
                {payments.map((payment) => (
                  <tr
                    key={payment.id}
                    onClick={() => setSelectedPaymentId(payment.id)}
                    style={{ cursor: "pointer" }}
                    title="Click to view details"
                  >
                    <td>{payment.isAdvance ? "Next bill (advance)" : payment.paymentDate.slice(0, 7)}</td>
                    <td>{payment.receivedOn || "-"}</td>
                    <td>{formatLbp(payment.amount)}</td>
                    <td>
                      <ReceiptLink receipt={payment.receiptRef} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {(selectedBill || selectedPayment) && (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={selectedBill ? "Bill details" : "Receipt / payment details"}
        >
          <div className="modal-card">
            <h3 style={{ marginTop: 0 }}>{selectedBill ? "Bill Details" : "Receipt / Payment Details"}</h3>
            {selectedBill ? (
              <div className="info-grid">
                <div>
                  <p className="muted">Month</p>
                  <p>{selectedBill.monthKey}</p>
                </div>
                <div>
                  <p className="muted">Previous Counter</p>
                  <p>{selectedBill.previousCounter}</p>
                </div>
                <div>
                  <p className="muted">New Counter</p>
                  <p>{selectedBill.newCounter}</p>
                </div>
                <div>
                  <p className="muted">Consumption (kWh)</p>
                  <p>{selectedBill.consumptionKwh}</p>
                </div>
                <div>
                  <p className="muted">Amount</p>
                  <p>{formatLbp(selectedBill.amount)}</p>
                </div>
                <div>
                  <p className="muted">Remaining</p>
                  <p>{formatLbp(selectedBill.remainingAmount)}</p>
                </div>
                <div>
                  <p className="muted">Status</p>
                  <p>{selectedBill.status}</p>
                </div>
                <div>
                  <p className="muted">Bill ID</p>
                  <p>{selectedBill.id}</p>
                </div>
                {toImageHref(selectedBill.counterImageUrl) ? (
                  <div style={{ gridColumn: "1 / -1" }}>
                    <p className="muted">Counter photo</p>
                    <img
                      src={toImageHref(selectedBill.counterImageUrl)}
                      alt="Counter"
                      onClick={() => setImageModalSrc(toImageHref(selectedBill.counterImageUrl))}
                      style={{
                        maxWidth: 220,
                        height: "auto",
                        borderRadius: 6,
                        border: "1px solid #d1d5db",
                        cursor: "pointer"
                      }}
                    />
                  </div>
                ) : null}
              </div>
            ) : selectedPayment ? (
              <div className="info-grid">
                <div>
                  <p className="muted">For</p>
                  <p>
                    {selectedPayment.isAdvance
                      ? "Next bill (advance)"
                      : selectedPayment.paymentDate.slice(0, 7)}
                  </p>
                </div>
                <div>
                  <p className="muted">Received on</p>
                  <p>{selectedPayment.receivedOn || "-"}</p>
                </div>
                <div>
                  <p className="muted">Amount</p>
                  <p>{formatLbp(selectedPayment.amount)}</p>
                </div>
                <div>
                  <p className="muted">Receipt Ref</p>
                  <p>
                    <ReceiptLink receipt={selectedPayment.receiptRef} />
                  </p>
                </div>
                <div>
                  <p className="muted">Payment ID</p>
                  <p>{selectedPayment.id}</p>
                </div>
              </div>
            ) : null}
            <div className="card-actions-right">
              <button
                type="button"
                className="danger-btn"
                onClick={() => {
                  setSelectedBillId(null);
                  setSelectedPaymentId(null);
                }}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
      {imageModalSrc ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Counter photo">
          <div className="modal-card">
            <div className="row-between">
              <h3 style={{ margin: 0 }}>Counter photo</h3>
              <button type="button" onClick={() => setImageModalSrc("")}>
                Close
              </button>
            </div>
            <img src={imageModalSrc} alt="Counter full size" style={{ width: "100%", height: "auto" }} />
          </div>
        </div>
      ) : null}
    </AppShell>
  );
}
