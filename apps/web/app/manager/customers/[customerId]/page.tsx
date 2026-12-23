"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { AppShell } from "../../../_components/app-shell";
import { managerNavItems } from "../../../_components/role-nav";
import { SimilarValueGuard } from "../../../_components/similar-value-guard";
import { MultiSelect } from "../../../_components/multi-select";
import { formatLbp, formatNumber } from "../../../../lib/format";
import { CustomerAccountCards } from "./account";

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
type AuditChange = { field: string; before: string; after: string };
type AuditEntry = {
  id: string;
  modifiedAt: string;
  section: "customer_info";
  rowKey?: string;
  changes: AuditChange[];
};

export default function ManagerCustomerDetailsPage({ params }: Props) {
  const [customer, setCustomer] = useState<CustomerDetails | null>(null);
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
        };
        setCustomer(payload.customer ?? null);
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

      <CustomerAccountCards customerId={params.customerId} />

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Changes to the customer&apos;s details</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          Changes made to the details above from this browser. Corrections of bills and payments are in the
          Corrections list.
        </p>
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
