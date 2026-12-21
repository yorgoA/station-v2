"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { AppShell } from "../../../_components/app-shell";
import { managerNavItems } from "../../../_components/role-nav";
import { SimilarValueGuard } from "../../../_components/similar-value-guard";
import { MultiSelect } from "../../../_components/multi-select";
import { formatLbp, formatNumber } from "../../../../lib/format";

type Props = { params: { customerId: string } };

type CustomerDetails = {
  id: string;
  customerNumber: string;
  fullName: string;
  phone: string;
  boxNumber: string;
  building: string;
  region: "mrah" | "printania";
  billingType: "metered" | "amp-only" | "both" | "fixed-monthly" | "free";
  subscribedAmpere: number | null;
  fixedMonthlyAmount: number;
  startingCounter: number;
  discountValue: number;
  discountPercent: number;
  status: string;
  isMonitor?: boolean;
  linkedCustomers?: Array<{ id: string; fullName: string; customerNumber: string }>;
};
type BillRow = {
  id: string;
  monthKey: string;
  previousCounter: number;
  newCounter: number;
  consumptionKwh: number;
  amount: number;
  remainingAmount: number;
  status: string;
  counterImageUrl?: string | null;
};
type PaymentRow = {
  id: string;
  amount: number;
  paymentDate: string;
  receiptRef: string;
};
type AuditChange = { field: string; before: string; after: string };
type AuditEntry = {
  id: string;
  modifiedAt: string;
  section: "customer_info" | "bill_row" | "payment_row";
  rowKey?: string;
  changes: AuditChange[];
};

export default function ManagerCustomerDetailsPage({ params }: Props) {
  const [customer, setCustomer] = useState<CustomerDetails | null>(null);
  const [bills, setBills] = useState<BillRow[]>([]);
  const [payments, setPayments] = useState<PaymentRow[]>([]);
  const [message, setMessage] = useState("");

  const [isEditingInfo, setIsEditingInfo] = useState(false);
  const [fullName, setFullName] = useState("");
  const [customerNumber, setCustomerNumber] = useState("");
  const [phone, setPhone] = useState("");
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
  const [selectedLinkedIds, setSelectedLinkedIds] = useState<string[]>([]);
  const [boxMode, setBoxMode] = useState<"existing" | "new">("existing");
  const [buildingMode, setBuildingMode] = useState<"existing" | "new">("existing");
  const [boxNameBlocking, setBoxNameBlocking] = useState(false);
  const [buildingNameBlocking, setBuildingNameBlocking] = useState(false);
  const [status, setStatus] = useState("active");
  const [billingPlan, setBillingPlan] = useState<CustomerDetails["billingType"]>("metered");
  const [subscribedAmpere, setSubscribedAmpere] = useState("");
  const [fixedMonthlyAmount, setFixedMonthlyAmount] = useState("");
  const [startingCounter, setStartingCounter] = useState("0");
  const [discountValue, setDiscountValue] = useState("0");
  const [discountPercent, setDiscountPercent] = useState("0");

  const [editingBillId, setEditingBillId] = useState<string | null>(null);
  const [billDraft, setBillDraft] = useState<BillRow | null>(null);
  const [imageModalSrc, setImageModalSrc] = useState("");
  const [editingPaymentId, setEditingPaymentId] = useState<string | null>(null);
  const [paymentDraft, setPaymentDraft] = useState<PaymentRow | null>(null);

  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [selectedAudit, setSelectedAudit] = useState<AuditEntry | null>(null);
  const [loading, setLoading] = useState(true);

  const auditStorageKey = `station_v2_manager_customer_audit:${params.customerId}`;

  useEffect(() => {
    fetch("/api/customers?region=all")
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to load box/building options.");
        const payload = (await response.json()) as {
          customers: Array<{
            id: string;
            fullName: string;
            customerNumber: string;
            boxNumber?: string;
            building?: string;
            isMonitor?: boolean;
          }>;
        };
        setAllCustomers(payload.customers ?? []);
      })
      .catch(() => setAllCustomers([]));
  }, []);

  useEffect(() => {
    fetch(`/api/customers/${params.customerId}`)
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to load customer details.");
        const payload = (await response.json()) as {
          customer: CustomerDetails;
          bills: BillRow[];
          payments: PaymentRow[];
        };
        setCustomer(payload.customer ?? null);
        setBills(payload.bills ?? []);
        setPayments(payload.payments ?? []);
        if (payload.customer) {
          setFullName(payload.customer.fullName);
          setCustomerNumber(payload.customer.customerNumber);
          setPhone(payload.customer.phone ?? "");
          setBoxNumber(payload.customer.boxNumber ?? "");
          setBuilding(payload.customer.building ?? "");
          setStatus(payload.customer.status ?? "active");
          setBillingPlan(payload.customer.billingType ?? "metered");
          setSubscribedAmpere(
            payload.customer.subscribedAmpere != null ? String(payload.customer.subscribedAmpere) : ""
          );
          setFixedMonthlyAmount(
            payload.customer.fixedMonthlyAmount ? String(payload.customer.fixedMonthlyAmount) : ""
          );
          setStartingCounter(String(payload.customer.startingCounter ?? 0));
          setDiscountValue(String(payload.customer.discountValue ?? 0));
          setDiscountPercent(String(payload.customer.discountPercent ?? 0));
          setSelectedLinkedIds((payload.customer.linkedCustomers ?? []).map((c) => c.id));
        }
      })
      .catch(() => {
        setCustomer(null);
        setBills([]);
        setPayments([]);
      })
      .finally(() => setLoading(false));
  }, [params.customerId]);
  const boxOptions = useMemo(
    () => Array.from(new Set(allCustomers.map((c) => String(c.boxNumber ?? "").trim()).filter(Boolean))),
    [allCustomers]
  );
  const buildingOptions = useMemo(
    () => Array.from(new Set(allCustomers.map((c) => String(c.building ?? "").trim()).filter(Boolean))),
    [allCustomers]
  );
  const linkableCustomerOptions = useMemo(
    () => allCustomers.filter((c) => !c.isMonitor && c.id !== customer?.id),
    [allCustomers, customer?.id]
  );

  useEffect(() => {
    const raw = window.localStorage.getItem(auditStorageKey);
    if (!raw) return;
    try {
      setAuditEntries(JSON.parse(raw) as AuditEntry[]);
    } catch {
      setAuditEntries([]);
    }
  }, [auditStorageKey]);

  useEffect(() => {
    window.localStorage.setItem(auditStorageKey, JSON.stringify(auditEntries));
  }, [auditEntries, auditStorageKey]);

  function addAudit(section: AuditEntry["section"], rowKey: string | undefined, changes: AuditChange[]) {
    if (changes.length === 0) return;
    setAuditEntries((prev) => [
      {
        id: `audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        modifiedAt: new Date().toLocaleString(),
        section,
        rowKey,
        changes
      },
      ...prev
    ]);
  }

  if (loading) {
    return (
      <AppShell title="Loading..." navItems={managerNavItems}>
        <p className="muted">Loading customer details...</p>
      </AppShell>
    );
  }

  if (!customer) {
    return (
      <AppShell title="Customer Not Found" subtitle="No customer matches this id" navItems={managerNavItems}>
        <Link href="/manager/customers" className="back-link">
          ← Back to Customers
        </Link>
      </AppShell>
    );
  }

  async function saveCustomerInfo() {
    if (!customer) return;
    if ((billingPlan === "amp-only" || billingPlan === "both") && !(Number(subscribedAmpere) > 0)) {
      setMessage("Subscribed ampere must be a positive number for amp-only/both billing.");
      return;
    }
    if (billingPlan === "fixed-monthly" && !(Number(fixedMonthlyAmount) > 0)) {
      setMessage("Fixed monthly amount must be a positive number for fixed-monthly billing.");
      return;
    }
    const discountValueNum = Number(discountValue || "0");
    const discountPercentNum = Number(discountPercent || "0");
    if (!Number.isFinite(discountValueNum) || discountValueNum < 0) {
      setMessage("Discount amount must be 0 or more.");
      return;
    }
    if (!Number.isFinite(discountPercentNum) || discountPercentNum < 0 || discountPercentNum > 100) {
      setMessage("Discount percentage must be between 0 and 100.");
      return;
    }
    if (boxNameBlocking || buildingNameBlocking) {
      setMessage("Confirm the new box/building name above before saving.");
      return;
    }
    const before = customer;
    const changes: AuditChange[] = [];
    if (fullName !== before.fullName)
      changes.push({ field: "fullName", before: before.fullName, after: fullName });
    if (customerNumber !== before.customerNumber)
      changes.push({ field: "customerNumber", before: before.customerNumber, after: customerNumber });
    if (phone !== (before.phone ?? ""))
      changes.push({ field: "phone", before: before.phone ?? "", after: phone });
    if (boxNumber !== (before.boxNumber ?? ""))
      changes.push({ field: "boxNumber", before: before.boxNumber ?? "", after: boxNumber });
    if (building !== (before.building ?? ""))
      changes.push({ field: "building", before: before.building ?? "", after: building });
    if (status !== before.status) changes.push({ field: "status", before: before.status, after: status });
    if (billingPlan !== before.billingType) {
      changes.push({ field: "billingType", before: before.billingType, after: billingPlan });
    }
    if (subscribedAmpere !== String(before.subscribedAmpere ?? "")) {
      changes.push({
        field: "subscribedAmpere",
        before: String(before.subscribedAmpere ?? ""),
        after: subscribedAmpere
      });
    }
    if (fixedMonthlyAmount !== String(before.fixedMonthlyAmount || "")) {
      changes.push({
        field: "fixedMonthlyAmount",
        before: String(before.fixedMonthlyAmount || ""),
        after: fixedMonthlyAmount
      });
    }
    if (startingCounter !== String(before.startingCounter ?? 0)) {
      changes.push({
        field: "startingCounter",
        before: String(before.startingCounter ?? 0),
        after: startingCounter
      });
    }
    if (discountValueNum !== (before.discountValue ?? 0)) {
      changes.push({
        field: "discountValue",
        before: String(before.discountValue ?? 0),
        after: String(discountValueNum)
      });
    }
    if (discountPercentNum !== (before.discountPercent ?? 0)) {
      changes.push({
        field: "discountPercent",
        before: String(before.discountPercent ?? 0),
        after: String(discountPercentNum)
      });
    }

    const response = await fetch(`/api/customers/${params.customerId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        section: "customer",
        fullName,
        customerNumber,
        phone,
        boxNumber,
        building,
        status,
        billingPlan,
        subscribedAmpere:
          billingPlan === "amp-only" || billingPlan === "both" ? Number(subscribedAmpere) : null,
        fixedMonthlyAmount: billingPlan === "fixed-monthly" ? Number(fixedMonthlyAmount) : 0,
        startingCounter:
          customer.isMonitor || billingPlan === "both" ? Number(startingCounter || "0") : undefined,
        linkedCustomerIds: customer.isMonitor ? selectedLinkedIds : undefined,
        discountValue: discountValueNum,
        discountPercent: discountPercentNum
      })
    });
    const payload = (await response.json()) as { error?: string };
    if (!response.ok) {
      setMessage(payload.error ?? "Failed to save customer info.");
      return;
    }
    setCustomer((prev) =>
      prev
        ? {
            ...prev,
            fullName,
            customerNumber,
            phone,
            boxNumber,
            building,
            status,
            billingType: billingPlan,
            subscribedAmpere:
              billingPlan === "amp-only" || billingPlan === "both" ? Number(subscribedAmpere) : null,
            fixedMonthlyAmount: billingPlan === "fixed-monthly" ? Number(fixedMonthlyAmount) : 0,
            startingCounter:
              customer.isMonitor || billingPlan === "both"
                ? Number(startingCounter || "0")
                : prev.startingCounter,
            discountValue: discountValueNum,
            discountPercent: discountPercentNum,
            linkedCustomers: customer.isMonitor
              ? linkableCustomerOptions.filter((c) => selectedLinkedIds.includes(c.id))
              : prev.linkedCustomers
          }
        : prev
    );
    addAudit("customer_info", undefined, changes);
    setIsEditingInfo(false);
    setMessage("Customer info saved.");
  }

  function openBillEdit(row: BillRow) {
    setEditingBillId(row.id);
    setBillDraft({ ...row });
  }

  async function saveBillEdit() {
    if (!billDraft || !editingBillId) return;
    const before = bills.find((b) => b.id === editingBillId);
    if (!before) return;
    const changes: AuditChange[] = [];
    if (billDraft.previousCounter !== before.previousCounter)
      changes.push({
        field: "previousCounter",
        before: String(before.previousCounter),
        after: String(billDraft.previousCounter)
      });
    if (billDraft.newCounter !== before.newCounter)
      changes.push({
        field: "newCounter",
        before: String(before.newCounter),
        after: String(billDraft.newCounter)
      });
    if (billDraft.amount !== before.amount)
      changes.push({ field: "amount", before: String(before.amount), after: String(billDraft.amount) });
    if (billDraft.remainingAmount !== before.remainingAmount)
      changes.push({
        field: "remainingAmount",
        before: String(before.remainingAmount),
        after: String(billDraft.remainingAmount)
      });
    if (billDraft.status !== before.status)
      changes.push({ field: "status", before: before.status, after: billDraft.status });

    const response = await fetch(`/api/customers/${params.customerId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        section: "bill",
        billId: billDraft.id,
        previousCounter: billDraft.previousCounter,
        newCounter: billDraft.newCounter,
        amount: billDraft.amount,
        remainingAmount: billDraft.remainingAmount,
        status: billDraft.status
      })
    });
    const payload = (await response.json()) as { error?: string };
    if (!response.ok) {
      setMessage(payload.error ?? "Failed to save bill.");
      return;
    }
    setBills((prev) =>
      prev.map((b) =>
        b.id === editingBillId
          ? { ...billDraft, consumptionKwh: Math.max(0, billDraft.newCounter - billDraft.previousCounter) }
          : b
      )
    );
    addAudit("bill_row", before.monthKey, changes);
    setEditingBillId(null);
    setBillDraft(null);
    setMessage("Bill saved.");
  }

  function openPaymentEdit(row: PaymentRow) {
    setEditingPaymentId(row.id);
    setPaymentDraft({ ...row });
  }

  async function savePaymentEdit() {
    if (!paymentDraft || !editingPaymentId) return;
    const before = payments.find((p) => p.id === editingPaymentId);
    if (!before) return;
    const changes: AuditChange[] = [];
    if (paymentDraft.amount !== before.amount)
      changes.push({ field: "amount", before: String(before.amount), after: String(paymentDraft.amount) });
    if (paymentDraft.paymentDate !== before.paymentDate)
      changes.push({ field: "paymentDate", before: before.paymentDate, after: paymentDraft.paymentDate });
    if (paymentDraft.receiptRef !== before.receiptRef)
      changes.push({ field: "receiptRef", before: before.receiptRef, after: paymentDraft.receiptRef });

    const response = await fetch(`/api/customers/${params.customerId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        section: "payment",
        paymentId: paymentDraft.id,
        amount: paymentDraft.amount,
        paymentDate: paymentDraft.paymentDate,
        receiptRef: paymentDraft.receiptRef
      })
    });
    const payload = (await response.json()) as { error?: string };
    if (!response.ok) {
      setMessage(payload.error ?? "Failed to save payment.");
      return;
    }
    setPayments((prev) => prev.map((p) => (p.id === editingPaymentId ? paymentDraft : p)));
    addAudit("payment_row", before.paymentDate, changes);
    setEditingPaymentId(null);
    setPaymentDraft(null);
    setMessage("Payment saved.");
  }

  return (
    <AppShell
      title={customer.fullName}
      subtitle={`Manager customer details • #${customer.customerNumber}`}
      navItems={managerNavItems}
      activeHref={customer.isMonitor ? "/manager/monitors" : "/manager/customers"}
    >
      <Link href={customer.isMonitor ? "/manager/monitors" : "/manager/customers"} className="back-link">
        ← Back to {customer.isMonitor ? "Monitors" : "Customers"}
      </Link>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Customer Information</h3>
        {isEditingInfo ? (
          <div className="filters-grid filters-grid-pro">
            <label>
              Name
              <input value={fullName} onChange={(e) => setFullName(e.target.value)} />
            </label>
            <label>
              Number
              <input value={customerNumber} onChange={(e) => setCustomerNumber(e.target.value)} />
            </label>
            <label>
              Phone
              <input value={phone} onChange={(e) => setPhone(e.target.value)} />
            </label>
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
            {customer.isMonitor ? (
              <label style={{ gridColumn: "1 / -1" }}>
                Linked Customers
                <MultiSelect
                  options={linkableCustomerOptions.map((option) => ({
                    id: option.id,
                    label: option.fullName,
                    sublabel: option.customerNumber
                  }))}
                  selectedIds={selectedLinkedIds}
                  onChange={setSelectedLinkedIds}
                  searchPlaceholder="Search by name or customer number..."
                  emptyMessage="No other customers available to link."
                />
                <p className="muted" style={{ margin: "4px 0 0" }}>
                  Loss = sum(linked customers&apos; kWh) − this monitor&apos;s kWh. Check every customer this
                  monitor covers (e.g. all apartments on a shared elevator meter).
                </p>
              </label>
            ) : null}
            <label>
              Status
              <select value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="active">active</option>
                <option value="paused">paused</option>
              </select>
            </label>
            <label>
              Billing plan
              <select
                value={billingPlan}
                onChange={(e) => setBillingPlan(e.target.value as CustomerDetails["billingType"])}
              >
                <option value="both">both</option>
                <option value="fixed-monthly">fixed-monthly</option>
                <option value="free">free customer</option>
                {billingPlan === "metered" ? <option value="metered">metered (legacy)</option> : null}
                {billingPlan === "amp-only" ? <option value="amp-only">amp-only (legacy)</option> : null}
              </select>
            </label>
            {billingPlan === "amp-only" || billingPlan === "both" ? (
              <label>
                Subscribed Ampere (A)
                <input
                  type="number"
                  value={subscribedAmpere}
                  onChange={(e) => setSubscribedAmpere(e.target.value)}
                  placeholder="e.g. 10"
                />
              </label>
            ) : null}
            {billingPlan === "fixed-monthly" ? (
              <label>
                Fixed Monthly Amount (LBP)
                <input
                  type="number"
                  value={fixedMonthlyAmount}
                  onChange={(e) => setFixedMonthlyAmount(e.target.value)}
                  placeholder="e.g. 500000"
                />
              </label>
            ) : null}
            {customer.isMonitor || billingPlan === "both" ? (
              <label>
                Starting Counter (kWh)
                <input
                  type="number"
                  value={startingCounter}
                  onChange={(e) => setStartingCounter(e.target.value)}
                  placeholder="0"
                />
                <p className="muted" style={{ margin: "4px 0 0" }}>
                  Only affects the first bill -- ignored once a bill has been posted for this customer.
                </p>
              </label>
            ) : null}
            {!customer.isMonitor && billingPlan !== "free" ? (
              <>
                <label>
                  Discount amount (LBP)
                  <input
                    type="number"
                    min={0}
                    value={discountValue}
                    onChange={(e) => setDiscountValue(e.target.value)}
                    placeholder="0"
                  />
                </label>
                <label>
                  Discount (%)
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={discountPercent}
                    onChange={(e) => setDiscountPercent(e.target.value)}
                    placeholder="0"
                  />
                  <p className="muted" style={{ margin: "4px 0 0" }}>
                    Taken off every bill approved from now on. Past bills don&apos;t change.
                  </p>
                </label>
              </>
            ) : null}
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
            <div>
              <p className="muted">Phone</p>
              <p>{customer.phone || "-"}</p>
            </div>
            <div>
              <p className="muted">Region</p>
              <p>{customer.region}</p>
            </div>
            <div>
              <p className="muted">Box</p>
              <p>{customer.boxNumber || "-"}</p>
            </div>
            <div>
              <p className="muted">Building</p>
              <p>{customer.building || "-"}</p>
            </div>
            <div>
              <p className="muted">Billing Type</p>
              <p>{customer.billingType}</p>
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
            {customer.billingType === "amp-only" || customer.billingType === "both" ? (
              <div>
                <p className="muted">Subscribed Ampere</p>
                <p>{customer.subscribedAmpere ?? "not set"}</p>
              </div>
            ) : null}
            {customer.billingType === "fixed-monthly" ? (
              <div>
                <p className="muted">Fixed Monthly Amount</p>
                <p>{formatLbp(customer.fixedMonthlyAmount)}</p>
              </div>
            ) : null}
            {customer.isMonitor || customer.billingType === "both" ? (
              <div>
                <p className="muted">Starting Counter</p>
                <p>{formatNumber(customer.startingCounter ?? 0)} kWh</p>
              </div>
            ) : null}
            {!customer.isMonitor && customer.billingType !== "free" ? (
              <div>
                <p className="muted">Discount</p>
                <p>
                  {customer.discountValue || customer.discountPercent
                    ? [
                        customer.discountValue ? formatLbp(customer.discountValue) : null,
                        customer.discountPercent
                          ? `${formatNumber(customer.discountPercent, { maxDecimals: 2 })}%`
                          : null
                      ]
                        .filter(Boolean)
                        .join(" + ")
                    : "None"}
                </p>
              </div>
            ) : null}
            <div>
              <p className="muted">Status</p>
              <p>{customer.status}</p>
            </div>
          </div>
        )}
        {message ? <p className="muted">{message}</p> : null}
        <div className="card-actions-right">
          {isEditingInfo ? (
            <>
              <button
                type="button"
                className="danger-btn"
                onClick={() => {
                  setBillingPlan(customer.billingType);
                  setSubscribedAmpere(
                    customer.subscribedAmpere != null ? String(customer.subscribedAmpere) : ""
                  );
                  setFixedMonthlyAmount(
                    customer.fixedMonthlyAmount ? String(customer.fixedMonthlyAmount) : ""
                  );
                  setIsEditingInfo(false);
                }}
              >
                Cancel
              </button>{" "}
              <button
                type="button"
                className="success-btn"
                onClick={saveCustomerInfo}
                disabled={boxNameBlocking || buildingNameBlocking}
                title={
                  boxNameBlocking || buildingNameBlocking
                    ? "Confirm the new box/building name above first"
                    : undefined
                }
              >
                Save Info
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => {
                setBillingPlan(customer.billingType);
                setSubscribedAmpere(
                  customer.subscribedAmpere != null ? String(customer.subscribedAmpere) : ""
                );
                setFixedMonthlyAmount(customer.fixedMonthlyAmount ? String(customer.fixedMonthlyAmount) : "");
                setIsEditingInfo(true);
              }}
            >
              Edit Customer Info
            </button>
          )}
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Bills (Editable)</h3>
        <table>
          <thead>
            <tr>
              <th>Month</th>
              <th>Previous</th>
              <th>Current</th>
              <th>kWh</th>
              <th>Amount</th>
              <th>Remaining</th>
              <th>Status</th>
              <th>Counter photo</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {bills.map((row) => {
              const href = (() => {
                const raw = String(row.counterImageUrl ?? "").trim();
                if (raw.startsWith("data:image/")) return raw;
                if (raw.startsWith("http://") || raw.startsWith("https://") || raw.startsWith("/"))
                  return raw;
                return "";
              })();
              return (
                <tr key={row.id}>
                  <td>{row.monthKey}</td>
                  <td>{row.previousCounter}</td>
                  <td>{row.newCounter}</td>
                  <td>{row.consumptionKwh}</td>
                  <td>{formatNumber(row.amount)}</td>
                  <td>{formatNumber(row.remainingAmount)}</td>
                  <td>{row.status}</td>
                  <td>
                    {href ? (
                      <img
                        src={href}
                        alt={`Counter ${row.monthKey}`}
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
                  <td>
                    <button type="button" onClick={() => openBillEdit(row)}>
                      Modify
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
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

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Payments & Receipts (Editable)</h3>
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Amount</th>
              <th>Receipt</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {payments.map((row) => (
              <tr key={row.id}>
                <td>{row.paymentDate}</td>
                <td>{row.amount}</td>
                <td>{row.receiptRef || "-"}</td>
                <td>
                  <button type="button" onClick={() => openPaymentEdit(row)}>
                    Modify
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Modification Log</h3>
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Section</th>
              <th>Row</th>
              <th>Fields</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {auditEntries.length === 0 ? (
              <tr>
                <td colSpan={5} className="muted">
                  No modifications logged yet.
                </td>
              </tr>
            ) : (
              auditEntries.map((entry) => (
                <tr key={entry.id}>
                  <td>{entry.modifiedAt}</td>
                  <td>{entry.section}</td>
                  <td>{entry.rowKey ?? "-"}</td>
                  <td>{entry.changes.length}</td>
                  <td>
                    <button type="button" onClick={() => setSelectedAudit(entry)}>
                      View
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {editingBillId && billDraft ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Edit bill">
          <div className="modal-card">
            <h3 style={{ marginTop: 0 }}>Modify Bill ({billDraft.monthKey})</h3>
            <div className="filters-grid filters-grid-pro">
              <label>
                Previous Counter
                <input
                  type="number"
                  value={billDraft.previousCounter}
                  onChange={(e) =>
                    setBillDraft((p) => (p ? { ...p, previousCounter: Number(e.target.value) } : p))
                  }
                />
              </label>
              <label>
                Current Counter
                <input
                  type="number"
                  value={billDraft.newCounter}
                  onChange={(e) =>
                    setBillDraft((p) => (p ? { ...p, newCounter: Number(e.target.value) } : p))
                  }
                />
              </label>
              <label>
                Amount
                <input
                  type="number"
                  value={billDraft.amount}
                  onChange={(e) => setBillDraft((p) => (p ? { ...p, amount: Number(e.target.value) } : p))}
                />
              </label>
              <label>
                Remaining
                <input
                  type="number"
                  value={billDraft.remainingAmount}
                  onChange={(e) =>
                    setBillDraft((p) => (p ? { ...p, remainingAmount: Number(e.target.value) } : p))
                  }
                />
              </label>
              <label>
                Status
                <select
                  value={billDraft.status}
                  onChange={(e) => setBillDraft((p) => (p ? { ...p, status: e.target.value } : p))}
                >
                  <option value="paid">paid</option>
                  <option value="unpaid">unpaid</option>
                </select>
              </label>
            </div>
            <div className="card-actions-right">
              <button
                type="button"
                className="danger-btn"
                onClick={() => {
                  setEditingBillId(null);
                  setBillDraft(null);
                }}
              >
                Cancel
              </button>{" "}
              <button type="button" className="success-btn" onClick={saveBillEdit}>
                Save Bill
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {editingPaymentId && paymentDraft ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Edit payment">
          <div className="modal-card">
            <h3 style={{ marginTop: 0 }}>Modify Payment</h3>
            <div className="filters-grid filters-grid-pro">
              <label>
                Amount
                <input
                  type="number"
                  value={paymentDraft.amount}
                  onChange={(e) => setPaymentDraft((p) => (p ? { ...p, amount: Number(e.target.value) } : p))}
                />
              </label>
              <label>
                Date
                <input
                  type="date"
                  value={paymentDraft.paymentDate}
                  onChange={(e) => setPaymentDraft((p) => (p ? { ...p, paymentDate: e.target.value } : p))}
                />
              </label>
              <label>
                Receipt Ref
                <input
                  value={paymentDraft.receiptRef}
                  onChange={(e) => setPaymentDraft((p) => (p ? { ...p, receiptRef: e.target.value } : p))}
                />
              </label>
            </div>
            <div className="card-actions-right">
              <button
                type="button"
                className="danger-btn"
                onClick={() => {
                  setEditingPaymentId(null);
                  setPaymentDraft(null);
                }}
              >
                Cancel
              </button>{" "}
              <button type="button" className="success-btn" onClick={savePaymentEdit}>
                Save Payment
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {selectedAudit ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Modification details">
          <div className="modal-card">
            <h3 style={{ marginTop: 0 }}>Modification Details</h3>
            <p className="muted">
              {selectedAudit.modifiedAt} • {selectedAudit.section}{" "}
              {selectedAudit.rowKey ? `• ${selectedAudit.rowKey}` : ""}
            </p>
            <table>
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Before</th>
                  <th>After</th>
                </tr>
              </thead>
              <tbody>
                {selectedAudit.changes.map((change, index) => (
                  <tr key={`${selectedAudit.id}-${index}`}>
                    <td>{change.field}</td>
                    <td>{change.before}</td>
                    <td>{change.after}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="card-actions-right">
              <button type="button" className="danger-btn" onClick={() => setSelectedAudit(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </AppShell>
  );
}
