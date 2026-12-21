// Checks that Station V2 prices a bill exactly like Hewis.
//
//   node --no-warnings scripts/hewis-parity.ts                          # built-in examples only
//   node --no-warnings scripts/hewis-parity.ts invoices.csv             # + real Hewis invoices
//   node --no-warnings scripts/hewis-parity.ts invoices.csv --psql URL  # + the DB function too
//
// Needs Node 23.6 or later (runs TypeScript directly). The CSV has one Hewis
// invoice per line, with this header:
//   month,kwh_price,consumption_kwh,ampere_fee,discount_value,discount_percent,hewis_total
// Real invoices are business data: keep them out of git (scripts/hewis-data/ is ignored).
// With --psql, URL must point at a database where migration 012 is applied; the
// check only calls bill_total_with_discount(), it reads and writes no table.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { calculateBillAmount, type BillAmountInput } from "../apps/web/lib/reports/pricing.ts";

type Case = { name: string; input: BillAmountInput; expected: number };

const both = (kwh: number, price: number, fee: number, extra: Partial<BillAmountInput> = {}): BillAmountInput => ({
  billingTypeKey: "both",
  isFreeCustomer: false,
  consumptionKwh: kwh,
  subscribedAmpere: 10,
  fixedMonthlyAmount: null,
  ampereTierPrice: fee,
  kwhPrice: price,
  roundingStep: 1000,
  ...extra
});

// Made-up numbers that exercise every rule of the Hewis formula.
const examples: Case[] = [
  { name: "exact thousand stays as is", input: both(300, 50000, 1000000), expected: 16000000 },
  { name: "rounded up, not to nearest", input: both(123, 45678, 685000), expected: 6304000 },
  { name: "fixed discount after rounding", input: both(123, 45678, 685000, { discountValue: 685000 }), expected: 5619000 },
  { name: "50% discount, rounded up again", input: both(123, 45678, 685000, { discountPercent: 50 }), expected: 3153000 },
  { name: "100% discount leaves the rounding remainder", input: both(123, 45678, 685000, { discountPercent: 100 }), expected: 606 },
  { name: "rounding off: exact amount", input: both(123, 45678, 685000, { discountValue: 685000, roundingStep: null }), expected: 5618394 },
  {
    name: "fixed monthly is rounded too",
    input: { ...both(0, 0, 0), billingTypeKey: "fixed-monthly", fixedMonthlyAmount: 500250, ampereTierPrice: null, kwhPrice: null },
    expected: 501000
  },
  { name: "free customer pays nothing", input: both(500, 50000, 685000, { isFreeCustomer: true, discountValue: 5 }), expected: 0 }
];

let failed = 0;
for (const c of examples) {
  const got = calculateBillAmount(c.input).amount;
  const ok = Math.abs(got - c.expected) < 0.005;
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${c.name}: ${got}${ok ? "" : ` (expected ${c.expected})`}`);
}
console.log(`Examples: ${examples.length - failed}/${examples.length} correct\n`);

const csvPath = process.argv[2];
if (csvPath && !csvPath.startsWith("--")) {
  const [header, ...lines] = readFileSync(csvPath, "utf8").trim().split(/\r?\n/);
  const cols = header.split(",");
  const rows = lines.map((line) => {
    const v = line.split(",");
    return Object.fromEntries(cols.map((k, i) => [k, k === "month" ? v[i] : Number(v[i])])) as Record<string, number>;
  });

  const appTotals = rows.map(
    (r) =>
      calculateBillAmount(
        both(r.consumption_kwh, r.kwh_price, r.ampere_fee, {
          discountValue: r.discount_value,
          discountPercent: r.discount_percent
        })
      ).amount
  );
  const report = (label: string, totals: number[]) => {
    const misses = rows.flatMap((r, i) => (Math.abs(totals[i] - r.hewis_total) < 0.005 ? [] : [{ ...r, got: totals[i] }]));
    console.log(`${label}: ${rows.length - misses.length}/${rows.length} invoices identical to Hewis`);
    for (const m of misses.slice(0, 20)) console.log("  differs:", JSON.stringify(m));
    return misses.length;
  };
  failed += report("App formula (apps/web/lib/reports/pricing.ts)", appTotals);

  const psqlAt = process.argv.indexOf("--psql");
  if (psqlAt > 0) {
    const url = process.argv[psqlAt + 1];
    const values = rows
      .map(
        (r, i) =>
          `(${i},${r.consumption_kwh}::numeric*${r.kwh_price}+${r.ampere_fee},${r.discount_value},${r.discount_percent})`
      )
      .join(",");
    const sql = `select v.i, t.total from (values ${values}) v(i, subtotal, dv, dp)
      cross join lateral bill_total_with_discount(v.subtotal, v.dv, v.dp, 1000) t order by v.i`;
    const out = execFileSync("psql", [url, "-At", "-F", ",", "-c", sql], { encoding: "utf8" });
    const dbTotals = out.trim().split("\n").map((line) => Number(line.split(",")[1]));
    failed += report("Database function (bill_total_with_discount)", dbTotals);
  }
}

process.exit(failed ? 1 : 0);
