// Turns an export of the V1 Google Sheet into one SQL file for Station V2.
//
//   node scripts/import-v1.mjs [dataDir] [outDir]     (default: scripts/v1-data for both)
//
// Reads customers.json, bills.json, payments.json ({ values: [[...]] }, header row first,
// as returned by the Sheets API) and config.json (prices; ampereTiers adds subscription prices V2 lacks). Writes import.sql and report.json.
// It never connects to V1 or to any database: applying import.sql is a separate, manual step.
// The files hold real customer data, so scripts/v1-data/ is git-ignored.
//
// Conversion rules
// - V1 bills carry the old balance forward (totalDue = month + previousUnpaidBalance). V2 keeps
//   every month separate, so a bill's amount is totalDue - previousUnpaidBalance.
// - What a customer still owes is placed on their newest months (payments settle the oldest debt
//   first). Where V1 dropped an unpaid balance instead of carrying it, that month stays unpaid.
// - Monitors become "M-" customers that are never charged.
// - payment_date is <bill month>-07, the convention record_payment() uses; the real date is in notes.
// - corrections.json (optional) fixes what V1 got wrong, only where V1 still holds the expected values:
//   bills          readings and amount of a month. Without "paid", the bill must be fully paid in V1, a
//                  customer's corrected months are never lowered in total, and no balance owed may change.
//                  With "paid" (someone confirmed what was collected) the rest of the bill becomes owed.
//   movePayments   a payment recorded on the wrong month: { paymentId, toBillId }
//   dropPayments   a payment typed twice or never received (someone confirmed it): { paymentId, expectedAmount }
//   payments       a payment typed with a wrong amount: { paymentId, expectedAmount, amount }. The bill must
//                  stay fully paid, so this never changes what is owed.
//   paidElsewhere  a bill V1 still shows as owed but another system shows as fully paid: { customerId, month,
//                  amount, source }. Applied only if the bill amounts agree; a bill V1 shows as paid is left alone.
//   customers      { id, set } changes a customer's card; { id, add } is a customer V1 does not have
//   addBills       bills V1 does not have, unpaid
//   dropBills      bills that should not exist; only when nothing was paid on them
//   dropCustomers  duplicates of another customer
//   openMonth      month V2 will bill itself: the unpaid fixed-price bills V1 created for it are left out
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dataDir = process.argv[2] ?? "scripts/v1-data";
const outDir = process.argv[3] ?? dataDir;
const load = (name) =>
  JSON.parse(readFileSync(join(dataDir, `${name}.json`), "utf8"))
    .values.slice(1)
    .filter((r) => r[0]?.trim());
const config = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));

const num = (v) => {
  const n = Number(v || 0);
  if (!Number.isFinite(n)) throw new Error(`Not a number: ${v}`);
  return n;
};
const r2 = (n) => Math.round(n * 100) / 100;
const r3 = (n) => Math.round(n * 1000) / 1000;
const isTrue = (v) =>
  ["true", "1", "yes"].includes(
    String(v ?? "")
      .trim()
      .toLowerCase()
  );
const uuid = (key) => {
  const h = createHash("md5").update(`station-v1:${key}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20)}`;
};
const q = (v) => (v === null || v === undefined || v === "" ? "null" : `'${String(v).replace(/'/g, "''")}'`);
const byKey = (rows, key) => Map.groupBy(rows, key);

const correctionsFile = join(dataDir, "corrections.json");
const corrections = {
  bills: [],
  movePayments: [],
  dropPayments: [],
  payments: [],
  paidElsewhere: [],
  dropCustomers: [],
  customers: [],
  addBills: [],
  dropBills: [],
  openMonth: null,
  ...(existsSync(correctionsFile) ? JSON.parse(readFileSync(correctionsFile, "utf8")) : {})
};
const dropped = new Set(corrections.dropCustomers.map((d) => d.id));

const allCustomers = load("customers").map((r) => ({
  id: r[0].trim(),
  name: r[1].trim(),
  phone: r[2]?.trim(),
  box: r[3]?.trim(),
  building: r[4]?.trim(),
  floor: r[5]?.trim(),
  apartment: r[6]?.trim(),
  amps: num(r[7]),
  type: (r[8] ?? "").trim().toUpperCase() || "BOTH",
  discount: num(r[9]),
  active: (r[10] || "ACTIVE").trim().toUpperCase() === "ACTIVE",
  notes: r[11]?.trim(),
  freeReason: r[13]?.trim(),
  discountPercent: num(r[14]),
  isMonitor: isTrue(r[15]),
  links: (r[16] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  category: r[17]?.trim(),
  fixed: num(r[18]),
  region: (r[19] ?? "").trim().toUpperCase() === "PRINTANIA" ? "printania" : "mrah"
}));
const customers = allCustomers.filter((c) => !dropped.has(c.id));
for (const { id, set, add } of corrections.customers) {
  const c = customers.find((x) => x.id === id);
  if (add && c) throw new Error(`Customer to add already exists: ${id}`);
  if (set && !c) throw new Error(`Customer to change not found: ${id}`);
  if (c) Object.assign(c, set);
  else
    customers.push({
      id,
      amps: 0,
      type: "BOTH",
      discount: 0,
      active: true,
      discountPercent: 0,
      isMonitor: false,
      links: [],
      fixed: 0,
      region: "mrah",
      ...add
    });
}
const allBills = load("bills").map((r) => ({
  id: r[0],
  customerId: r[1],
  month: r[2],
  prev: num(r[3]),
  next: num(r[4]),
  kwh: num(r[5]),
  ampPrice: num(r[6]),
  kwhPrice: num(r[7]),
  charges: num(r[8]) + num(r[9]),
  discount: num(r[10]),
  carry: num(r[11]),
  due: num(r[12]),
  paid: num(r[13]),
  remaining: num(r[14]),
  type: (r[18] ?? "").trim().toUpperCase()
}));
let bills = allBills.filter((b) => !dropped.has(b.customerId));
const allPayments = load("payments").map((r) => ({
  id: r[0],
  billId: r[1],
  customerId: r[2],
  date: r[3],
  amount: num(r[4]),
  receipt: r[5],
  method: r[6],
  note: r[7]?.trim()
}));
let payments = allPayments.filter((p) => !dropped.has(p.customerId));

const report = {
  duplicateBills: [],
  duplicatePaymentsSkipped: [],
  counterWentDown: [],
  lostCarryOver: [],
  overpaid: [],
  zeroAmps: [],
  multipleMonitors: [],
  corrected: [],
  correctionsNotApplied: [],
  owedChanged: [],
  paymentsMoved: [],
  paymentsDropped: [],
  paymentsCorrected: [],
  paidElsewhere: [],
  billsAdded: [],
  billsDropped: [],
  droppedCustomers: allCustomers.filter((c) => dropped.has(c.id)).map((c) => c.name),
  monitorBillsZeroed: { count: 0, amount: 0 }
};
const customerById = new Map(customers.map((c) => [c.id, c]));
const label = (id) => customerById.get(id)?.name ?? id;

// ---- monitors -------------------------------------------------------------
const monitors = [];
const monitorOf = new Map(); // V1 customer id -> monitor uuid
const usedNames = new Set();
// The most specific monitor (fewest linked customers) wins: V2 allows one per customer.
for (const m of customers.filter((c) => c.isMonitor).sort((a, b) => a.links.length - b.links.length)) {
  let name = m.name;
  for (let i = 2; usedNames.has(`${m.region}|${name}`); i++) name = `${m.name} ${i}`;
  usedNames.add(`${m.region}|${name}`);
  const id = uuid(`monitor:${m.id}`);
  monitors.push({ id, region: m.region, name });
  monitorOf.set(m.id, id);
  for (const link of m.links) {
    if (monitorOf.has(link)) report.multipleMonitors.push({ customer: label(link), notLinkedTo: m.name });
    else monitorOf.set(link, id);
  }
}

// ---- corrections ----------------------------------------------------------
const billById = new Map(bills.map((b) => [b.id, b]));
for (const { paymentId, toBillId } of corrections.movePayments) {
  const p = payments.find((x) => x.id === paymentId);
  const from = p && billById.get(p.billId);
  const to = billById.get(toBillId);
  const info = {
    customer: from && label(from.customerId),
    from: from?.month,
    to: to?.month,
    amount: p?.amount
  };
  // Nothing else may be paid on the target, and an old balance inside the source can only be the target's.
  if (
    !from ||
    !to ||
    from.customerId !== to.customerId ||
    (from.carry && from.carry !== to.remaining) ||
    to.carry ||
    to.paid ||
    to.due > p.amount
  ) {
    report.correctionsNotApplied.push({ ...info, reason: "payment to move is not as expected in V1" });
    continue;
  }
  p.billId = to.id;
  p.note = [p.note, `Moved at import from ${from.month}`].filter(Boolean).join(" | ");
  from.due = r2(from.due - from.carry);
  from.carry = 0;
  from.paid = r2(from.paid - p.amount);
  from.remaining = Math.max(0, r2(from.due - from.paid));
  to.paid = p.amount;
  to.remaining = 0;
  report.paymentsMoved.push(info);
}
for (const { paymentId, expectedAmount } of corrections.dropPayments) {
  const p = payments.find((x) => x.id === paymentId);
  const b = p && billById.get(p.billId);
  const info = { customer: b && label(b.customerId), month: b?.month, amount: p?.amount };
  if (!b || p.amount !== expectedAmount || b.paid < p.amount) {
    report.correctionsNotApplied.push({ ...info, reason: "payment to leave out is not as expected in V1" });
    continue;
  }
  payments = payments.filter((x) => x !== p);
  b.paid = r2(b.paid - p.amount);
  b.remaining = Math.max(0, r2(b.due - b.paid));
  report.paymentsDropped.push(info);
}
for (const { paymentId, expectedAmount, amount } of corrections.payments) {
  const p = payments.find((x) => x.id === paymentId);
  const b = p && billById.get(p.billId);
  const info = { customer: b && label(b.customerId), month: b?.month, from: p?.amount, to: amount };
  const paid = b && r2(b.paid - p.amount + amount);
  if (!b || p.amount !== expectedAmount || b.remaining > 0 || paid < b.due) {
    report.correctionsNotApplied.push({ ...info, reason: "payment to correct is not as expected in V1" });
    continue;
  }
  p.note = [p.note, `Corrected at import, V1 had ${p.amount}`].filter(Boolean).join(" | ");
  p.amount = amount;
  b.paid = paid;
  report.paymentsCorrected.push(info);
}
const paymentsByBill = byKey(payments, (p) => p.billId);

const toDrop = new Map(corrections.dropBills.map((d) => [d.billId, d]));
bills = bills.filter((b) => {
  const d = toDrop.get(b.id);
  const billedByV2 = b.month === corrections.openMonth && b.type === "FIXED_MONTHLY";
  if (!d && !billedByV2) return true;
  const info = { customer: label(b.customerId), month: b.month, amount: r2(b.due - b.carry) };
  const hasLaterBill = bills.some((o) => o.customerId === b.customerId && o.month > b.month && o.carry > 0);
  if (b.paid || paymentsByBill.has(b.id) || hasLaterBill || (d && b.due !== d.expectedDue)) {
    report.correctionsNotApplied.push({ ...info, reason: "bill to leave out is not as expected in V1" });
    return true;
  }
  report.billsDropped.push({ ...info, reason: d ? "should not exist" : "V2 will bill it" });
  return false;
});
for (const { customerId, month, amount, ...rest } of corrections.addBills) {
  if (bills.some((b) => b.customerId === customerId && b.month === month)) {
    report.correctionsNotApplied.push({ customer: label(customerId), month, reason: "V1 now has this bill" });
    continue;
  }
  const money = { charges: amount, carry: 0, due: amount, paid: 0, remaining: amount };
  const b = { id: `added:${customerId}:${month}`, customerId, month, discount: 0, ...rest, ...money };
  bills.push(b);
  billById.set(b.id, b);
  report.billsAdded.push({ customer: label(customerId), month, amount });
}

const correctionOf = new Map(); // V1 bill id -> correction
for (const [, list] of byKey(corrections.bills, (x) => billById.get(x.billId)?.customerId)) {
  const usable = [];
  const refuse = (x, reason) =>
    report.correctionsNotApplied.push({ customer: x.customer, month: x.month, reason });
  for (const x of list) {
    const b = billById.get(x.billId);
    if (!b) refuse(x, "bill no longer in V1");
    else if (b.prev !== x.expected.prev || b.next !== x.expected.next || b.due !== x.expected.due)
      refuse(x, "changed in V1 since the correction was written");
    else if (x.paid !== undefined) {
      if (b.paid !== x.expected.paid) refuse(x, "payment changed in V1 since the correction was written");
      else if (x.paid > x.amount) throw new Error(`${x.customer} ${x.month}: paid more than the bill`);
      else correctionOf.set(x.billId, x);
    } else if (b.remaining > 0 || b.paid < b.due || b.carry > 0) refuse(x, "not fully paid in V1");
    else if (!paymentsByBill.has(b.id)) refuse(x, "no payment recorded in V1");
    else if (bills.some((o) => o !== b && o.customerId === b.customerId && o.month === b.month))
      refuse(x, "two bills for this month");
    else usable.push(x);
  }
  const total = (key) => usable.reduce((sum, x) => sum + key(x), 0);
  if (total((x) => x.amount) < total((x) => x.expected.due))
    for (const x of usable) refuse(x, "would lower what the customer was billed and paid");
  else for (const x of usable) correctionOf.set(x.billId, x);
}

// ---- bills ----------------------------------------------------------------
// Splits where V1 lost a balance, then puts what each part still owes on its newest months.
function placeOwed(c, months, lost = []) {
  const parts = [[]];
  months.forEach((b, i) => {
    const before = months[i - 1];
    if (before && !c.isMonitor && before.remaining - b.carry > 1) {
      lost.push({ customer: c.name, month: before.month, amount: r2(before.remaining - b.carry) });
      parts.push([]);
    }
    parts.at(-1).push(b);
  });
  const owed = new Map();
  for (const part of parts) {
    let left = part.at(-1).remaining;
    for (const b of [...part].reverse()) {
      const take = Math.min(left, Math.max(0, r2(b.due - b.carry)));
      owed.set(b.id, take);
      left = r2(left - take);
    }
    if (left > 1) throw new Error(`${c.name}: ${left} owed cannot be placed on any month`);
  }
  return owed;
}

const skippedPayments = new Set();
const billTarget = new Map(); // V1 bill id -> imported bill
const outBills = [];
const firstCounter = new Map();
const paidElsewhere = new Map(corrections.paidElsewhere.map((x) => [`${x.customerId} ${x.month}`, x]));

for (const [customerId, list] of byKey(bills, (b) => b.customerId)) {
  const c = customerById.get(customerId);
  if (!c) throw new Error(`Bill for unknown customer ${customerId}`);
  const months = [];
  for (const [month, same] of [...byKey(list, (b) => b.month)].sort(([a], [b]) => a.localeCompare(b))) {
    // Same customer billed twice for one month: keep one bill and one of the identical payments.
    const [keep, ...extra] = same.sort((a, b) => b.paid - a.paid);
    const kept = (paymentsByBill.get(keep.id) ?? []).map((p) => p.amount);
    for (const d of extra) {
      if (d.due !== keep.due) throw new Error(`Different duplicate bills: ${c.name} ${month}`);
      report.duplicateBills.push({ customer: c.name, month, amount: d.due });
      for (const p of paymentsByBill.get(d.id) ?? []) {
        if (!kept.includes(p.amount)) continue;
        skippedPayments.add(p.id);
        report.duplicatePaymentsSkipped.push({ customer: c.name, month, date: p.date, amount: p.amount });
      }
    }
    months.push(keep);
    for (const b of same) billTarget.set(b.id, keep);
  }

  const owed = placeOwed(c, months, report.lostCarryOver);
  const correct = (wanted) =>
    months.forEach((b, i) => {
      const x = correctionOf.get(b.id);
      if (!x || !wanted(x)) return;
      const paid = x.paid ?? x.amount;
      const { prev, next, ampPrice, kwhPrice, discount, type = b.type } = x;
      months[i] = { ...b, prev, next, ampPrice, kwhPrice, discount, type, carry: 0, due: x.amount, paid };
      report.corrected.push({
        customer: c.name,
        month: b.month,
        from: r2(b.due - b.carry),
        to: x.amount,
        paid
      });
      if (x.paid === undefined) return;
      const owes = r2(x.amount - x.paid);
      report.owedChanged.push({ customer: c.name, month: b.month, from: owed.get(b.id), to: owes });
      owed.set(b.id, owes);
    });
  correct((x) => x.paid === undefined);
  const owedAfter = placeOwed(c, months);
  for (const [id, amount] of owed)
    if (owedAfter.get(id) !== amount) throw new Error(`${c.name}: a correction changes what is still owed`);
  correct((x) => x.paid !== undefined);

  firstCounter.set(customerId, Math.max(0, months[0].prev));
  for (const b of months) {
    let amount = Math.max(0, r2(b.due - b.carry));
    if (c.isMonitor) {
      report.monitorBillsZeroed.count++;
      report.monitorBillsZeroed.amount = r2(report.monitorBillsZeroed.amount + amount);
      amount = 0;
    }
    let prev = Math.max(0, b.prev);
    if (b.next < prev) {
      report.counterWentDown.push({
        customer: c.name,
        month: b.month,
        from: b.prev,
        to: b.next,
        type: b.type
      });
      prev = b.next;
    }
    if (b.paid - b.due > 1000)
      report.overpaid.push({
        customer: c.name,
        month: b.month,
        due: b.due,
        paid: b.paid,
        extra: r2(b.paid - b.due)
      });
    let remaining = c.isMonitor ? 0 : r2(Math.min(amount, owed.get(b.id)));
    const settled = paidElsewhere.get(`${customerId} ${b.month}`);
    paidElsewhere.delete(`${customerId} ${b.month}`);
    if (settled && remaining > 0) {
      const info = { customer: c.name, month: b.month, amount: remaining };
      if (Math.abs(settled.amount - amount) > 1000)
        report.correctionsNotApplied.push({
          ...info,
          reason: `paid in ${settled.source}, but the bill there is ${settled.amount}`
        });
      else {
        payments.push({
          id: `elsewhere:${b.id}`,
          billId: b.id,
          customerId,
          date: "an unknown date",
          amount: remaining,
          note: `Paid according to ${settled.source}`
        });
        report.paidElsewhere.push(info);
        remaining = 0;
      }
    }
    const metered = ["BOTH", "KWH_ONLY"].includes(b.type);
    const ampere = ["BOTH", "AMPERE_ONLY"].includes(b.type);
    outBills.push(
      `(${q(uuid(`bill:${b.id}`))},${q(uuid(`customer:${customerId}`))},${q(b.month)},${q(c.region)},` +
        `${r3(prev)},${r3(b.next)},${r3(b.next - prev)},${amount},${r2(amount - remaining)},${remaining},` +
        `'${remaining > 0 ? "unpaid" : "paid"}',${ampere ? b.ampPrice : "null"},${metered ? b.kwhPrice : "null"},` +
        `${amount === 0 ? 0 : r2(amount + b.discount)},${amount === 0 ? 0 : b.discount})`
    );
  }
}

for (const x of paidElsewhere.values())
  report.correctionsNotApplied.push({
    customer: label(x.customerId),
    month: x.month,
    reason: `paid in ${x.source}, but there is no such bill`
  });

// ---- customers ------------------------------------------------------------
const typeKey = {
  BOTH: "both",
  AMPERE_ONLY: "amp-only",
  KWH_ONLY: "metered",
  FIXED_MONTHLY: "fixed-monthly",
  FREE: "metered"
};
const categoryKey = { elevator: "elevator", theftcontroller: "theft-controller" };
const seq = { C: 0, M: 0 };
const outCustomers = customers.map((c) => {
  const prefix = c.isMonitor ? "M" : "C";
  const number = `${prefix}-${String(++seq[prefix]).padStart(4, "0")}`;
  const key = c.isMonitor ? "metered" : typeKey[c.type];
  if (!key) throw new Error(`Unknown billing type ${c.type}`);
  let amps = c.amps > 0 ? c.amps : null;
  if (!amps && (key === "both" || key === "amp-only")) {
    amps = 1; // V2 needs a value; 1 A is charged at the lowest tier, exactly like V1 did.
    report.zeroAmps.push(c.name);
  }
  const notes = [
    c.isMonitor && categoryKey[c.category] ? `monitorCategory:${categoryKey[c.category]}` : "",
    c.notes,
    c.freeReason ? `Free: ${c.freeReason}` : "",
    c.floor ? `Floor: ${c.floor}` : "",
    c.apartment ? `Apartment: ${c.apartment}` : "",
    `V1: ${c.id}`
  ];
  return (
    `(${q(uuid(`customer:${c.id}`))},${q(number)},${q(c.name)},${q(c.region)},${q(monitorOf.get(c.id))},${q(key)},` +
    `${q(c.box)},${q(c.building)},${q(c.phone)},${amps ?? "null"},${c.type === "FIXED_MONTHLY" ? c.fixed : 0},` +
    `${c.isMonitor || c.type === "FREE"},'${c.active ? "active" : "paused"}',${firstCounter.get(c.id) ?? 0},` +
    `${c.discount},${c.discountPercent},${q(notes.filter(Boolean).join(" | "))})`
  );
});

// ---- payments and prices --------------------------------------------------
// A corrected bill keeps its first payment, with the corrected amount; the V1 amounts stay in the note.
for (const [id, x] of correctionOf) {
  if (billTarget.get(id).id !== id)
    throw new Error(`${x.customer} ${x.month}: correct the bill that is kept`);
  const amount = x.paid ?? x.amount;
  const [first, ...others] = paymentsByBill.get(id) ?? [];
  if (first && amount > 0) {
    if (first.amount !== amount || others.length) {
      const was = [first, ...others].map((p) => p.amount).join(" + ");
      first.note = [first.note, `Corrected at import, V1 had ${was}`].filter(Boolean).join(" | ");
    }
    first.amount = amount;
  } else if (amount > 0)
    payments.push({
      id: `correction:${id}`,
      billId: id,
      customerId: billById.get(id).customerId,
      date: "an unknown date",
      amount,
      note: "Confirmed as paid, no payment in V1"
    });
  else if (first) skippedPayments.add(first.id);
  for (const p of others) skippedPayments.add(p.id);
}
const outPayments = payments
  .filter((p) => !skippedPayments.has(p.id))
  .map((p) => {
    const bill = billTarget.get(p.billId);
    if (!bill || bill.customerId !== p.customerId) throw new Error(`Payment ${p.id} has no matching bill`);
    const notes = [`Paid on ${p.date}`, p.note].filter(Boolean).join(" | ");
    return (
      `(${q(uuid(`payment:${p.id}`))},${q(uuid(`customer:${p.customerId}`))},${q(uuid(`bill:${bill.id}`))},` +
      `${p.amount},${q(`${bill.month}-07`)},${q((p.method || "CASH").toLowerCase())},${q(p.receipt)},${q(notes)})`
    );
  });

const tariffs = { ...config.tariffs };
report.pricesTakenFromBills = {};
for (const [month, list] of byKey(bills, (b) => b.month)) {
  if (tariffs[month]) continue;
  const counts = Map.groupBy(
    list.filter((b) => b.kwhPrice > 0),
    (b) => b.kwhPrice
  );
  if (!counts.size) continue;
  tariffs[month] = [...counts].sort((a, b) => b[1].length - a[1].length)[0][0];
  report.pricesTakenFromBills[month] = tariffs[month];
}

// ---- output ---------------------------------------------------------------
const insert = (sql, rows, tail) => {
  const out = [];
  for (let i = 0; i < rows.length; i += 500)
    out.push(`${sql}\n${rows.slice(i, i + 500).join(",\n")}\n${tail};`);
  return out.join("\n");
};
const sql = `-- Generated by scripts/import-v1.mjs. Contains customer data: do not commit.
begin;
do $$ begin
  if exists (select 1 from customers) then
    raise exception 'customers is not empty: nothing was imported';
  end if;
end $$;
${insert(
  "insert into monitors (id, region_id, name) select v.id::uuid, r.id, v.name from (values",
  monitors.map((m) => `(${q(m.id)},${q(m.region)},${q(m.name)})`),
  ") v(id, region, name) join regions r on r.code = v.region"
)}
${insert(
  `insert into customers (id, customer_number, full_name, region_id, monitor_id, billing_type_id, box_number, building, phone,
  subscribed_ampere, fixed_monthly_amount, is_free_customer, status, starting_counter, discount_value, discount_percent, notes)
select v.id::uuid, v.number, v.name, r.id, v.monitor::uuid, t.id, v.box, v.building, v.phone,
  v.amps::integer, v.fixed, v.free, v.status, v.counter, v.dv, v.dp, v.notes from (values`,
  outCustomers,
  `) v(id, number, name, region, monitor, type, box, building, phone, amps, fixed, free, status, counter, dv, dp, notes)
join regions r on r.code = v.region join billing_types t on t.key = v.type`
)}
${insert(
  "insert into monthly_kwh_tariffs (month_key, kwh_price, usd_rate) values",
  Object.entries(tariffs)
    .sort()
    .map(([m, p]) => `(${q(m)},${p},${config.usdRate})`),
  "on conflict (month_key) do update set kwh_price = excluded.kwh_price, usd_rate = excluded.usd_rate"
)}
${
  Object.keys(config.ampereTiers ?? {}).length
    ? insert(
        "insert into ampere_price_tiers (amp, price) values",
        Object.entries(config.ampereTiers).map(([amp, price]) => `(${Number(amp)},${num(price)})`),
        "on conflict (amp) do update set price = excluded.price"
      )
    : ""
}
${insert(
  `insert into bills (id, customer_id, month_key, region_id, previous_counter, new_counter, consumption_kwh,
  amount, paid_amount, remaining_amount, status, ampere_price_snapshot, kwh_price_snapshot, subtotal_amount, discount_amount)
select v.id::uuid, v.customer::uuid, v.month, r.id, v.prev, v.next, v.kwh, v.amount, v.paid, v.remaining, v.status,
  v.amp::numeric, v.price::numeric, v.subtotal, v.discount from (values`,
  outBills,
  `) v(id, customer, month, region, prev, next, kwh, amount, paid, remaining, status, amp, price, subtotal, discount)
join regions r on r.code = v.region`
)}
${insert(
  `insert into payments (id, customer_id, bill_id, amount, payment_date, method, receipt_image_url, notes)
select v.id::uuid, v.customer::uuid, v.bill::uuid, v.amount, v.date::date, v.method, v.receipt, v.notes from (values`,
  outPayments,
  ") v(id, customer, bill, amount, date, method, receipt, notes)"
)}
do $$ begin
  if (select count(*) from customers) <> ${outCustomers.length}
     or (select count(*) from bills) <> ${outBills.length}
     or (select count(*) from payments) <> ${outPayments.length} then
    raise exception 'row counts differ from the V1 export: rolled back';
  end if;
end $$;
commit;
`;
writeFileSync(join(outDir, "import.sql"), sql);
report.counts = { customers: seq.C, monitors: seq.M, bills: outBills.length, payments: outPayments.length };
writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 2));
console.log(report.counts);
for (const [k, v] of Object.entries(report)) if (Array.isArray(v)) console.log(`${k}: ${v.length}`);
console.log(
  "monitor bills set to 0:",
  report.monitorBillsZeroed,
  "| prices from bills:",
  report.pricesTakenFromBills
);
