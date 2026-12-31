# Station V2

Station V2 is the billing and operations system for a private electricity generator provider (subscribers pay a private generator operator for power, on top of/instead of unreliable national grid supply — a common setup in Lebanon). It replaces a Google Sheets–based workflow (the "V1" system, `electricity-mvp` / `Station_V2/`) with a proper Postgres-backed app: customer records, monthly meter-reading billing, payment tracking, a manager-review workflow, and loss/collections reporting.

The provider currently serves three regions/stations — **Mrah Ghanem** (`mrah`), **Printania** (`printania`) and **Mar Chaaya** (`marchaaya`) — each with its own generator, customers, and monthly billing batch. Mar Chaaya was added empty (migration `020`); its customers are loaded later. The Today page, the manager home and the portal's KPI page read the stations from `regions`; the station filters and forms read `apps/web/lib/constants/stations.ts`.

## What the app actually does

1. **Customer registry** — every subscriber has a region, an optional "monitor" (sub-meter) relationship, a billing type, and free-customer status.
2. **Monthly meter-reading entry** — an employee walks the region, photographs each meter, and records the counter reading for the month.
3. **Manager review workflow** — readings are batched per `(month, region)` and go through `draft → pending_review → changes_requested → approved_posted`. Once approved, a batch (and its line items) becomes immutable — enforced by Postgres triggers, not just app logic.
4. **Billing & payments** — approved readings become `bills`; `payments` are recorded against a customer/bill and reduce the remaining balance.
5. **QR-based collection** — a collector can scan/enter a customer number, log a cash collection with a receipt photo, and hand it off for employee validation (`pending_employee_validation → validated_by_employee`).
6. **The month at a glance** — the manager home shows the month's money and energy; tapping a number opens the list behind it: Bills, Payments, or Loss and monitors (by generator, free customers, monitor meters).

## Roles

| Role | Can do |
|---|---|
| **Manager** | Approve/reject monthly billing batches (with mandatory note on rejection), manage pricing settings, enter generator kWh per month/region, see the month at a glance and the lists behind its numbers, manage accounts. **Phone view** in the menu opens the owner's `/today` page. |
| **Employee** | Enter monthly meter readings, record payments/receipts, submit batches for manager review, limited customer edits (phone, box number, building, status), validate collector handoffs. |
| **Collector** | Scan a customer QR/number, log a cash collection amount with a photo receipt. |
| **Owner** | Open the read-only `/today` page (cash collected today, the month's bills, energy, what needs attention), for all the stations or one at a time. No menu, no other page, no action; made to be added to a phone's home screen. |

## The billing calculations

Pricing is stored in Postgres (`ampere_price_tiers`, `monthly_kwh_tariffs`) and managed from the Manager → Settings → Pricing screen via `/api/settings/pricing*`. The shared calculation logic lives in [`apps/web/lib/reports/pricing.ts`](apps/web/lib/reports/pricing.ts) (TS side, used for report previews) and `approve_billing_batch()` in [`db/schema.sql`](db/schema.sql) (DB side, authoritative). Two things drive a bill:

- **Ampere tier price** — a fixed monthly fee based on the customer's subscribed amperage (e.g. 5A → 385,000 LBP, 10A → 685,000 LBP, up to 180A → 10,885,000 LBP). Looked up by exact match, or the next tier below if the exact amperage isn't in the table. These are *current* prices, not month-keyed — editing one only affects batches approved afterward, since every approved bill freezes its own price snapshot.
- **kWh tariff** — a price-per-kWh set **per calendar month** (e.g. 2026-05: 54,335 LBP/kWh), because generator fuel costs fluctuate. There is **no fallback price** — a batch cannot be approved for a month until its tariff is explicitly entered. This is deliberate: meter readings can be submitted anytime, but nothing gets priced with a stale or guessed number.

Billing types determine which components apply to a given customer:
- `metered` — billed on consumption (kWh) only.
- `amp-only` — billed on the ampere tier only (flat monthly fee, no meter reading needed).
- `both` — ampere fee + consumption charge combined.
- `fixed-monthly` — a flat recurring charge unrelated to metering.
- `free` — no charge; the meter reading is optional at billing entry and only tracks consumption (also used for monitor meters).

Per meter reading:
```
consumption_kwh    = new_counter - previous_counter          (must be >= 0)
consumption_charge = consumption_kwh * kwh_price_for_month
ampere_charge      = fixed price for the customer's subscribed ampere tier
subtotal           = ampere_charge + consumption_charge      (per billing type, see above)
discount           = discount_value + subtotal * discount_percent / 100   (per customer)
bill_amount        = subtotal - discount                     (rounding off)
remaining_amount   = amount - paid_amount                    (DB-enforced check constraint)
```

**Rounding** (Manager → Settings → Pricing, off by default) makes totals match Hewis, the system this replaces. When on, the subtotal is rounded **up** to the next 1,000 LBP, the discount is taken off, and the result is rounded up again, except when less than 1,000 is left (a 100% discount), which is kept as is. Turning it on or off only affects batches approved afterwards. Each bill keeps `subtotal_amount`, `discount_amount` and `rounding_step_snapshot` (NULL = not rounded), frozen like its prices. `node --no-warnings scripts/hewis-parity.ts` checks the formula; pass a CSV of real Hewis invoices to compare against them (keep that file in the git-ignored `scripts/hewis-data/`).

**Loss analysis** compares what the generator produced against what was actually billed, to surface technical loss, theft, or free-customer usage:
```
loss_percent = (generator_kwh - billed_kwh_to_paying_customers) / generator_kwh * 100
```
This is computed in SQL ([`db/verify_calculation_parity.sql`](db/verify_calculation_parity.sql)) against `generator_monthly_readings` vs. `bills`.

The manager home (`/manager/dashboard`, "the month at a glance") and `/today` show this figure, and the month's money, from one place: [`apps/web/lib/today/month-figures.ts`](apps/web/lib/today/month-figures.ts). The generator kWh is typed on the manager home, once a month per region, and saved in `generator_monthly_readings`, so every device reads the same value. Monitor meters (customer numbers starting with `M-`) are shown in their own block and are never added to a customer total.

Each number of the manager home opens the list behind it, read-only and manager-only: `/manager/bills`, `/manager/payments` and `/manager/loss` ([`apps/web/lib/manager/lists.ts`](apps/web/lib/manager/lists.ts)). A list adds up to the number that opened it. The Payments list also says when the payments kept for a month do not add up to what its bills count as paid (a payment above its bill, or a bill counted as paid with no payment kept). These lists replace the former Reports pages, whose addresses redirect to them.

> Note: `calculated_amount` on `billing_batch_items` is still just raw kWh consumption at *submission* time — that's expected, it's draft data. Real pricing only happens once, at the moment a manager approves a batch: `POST /api/billing/batches/[batchId]/approve` calls `approve_billing_batch()`, which prices every item, writes the real `bills` rows, snapshots the ampere/kWh prices used (`ampere_price_snapshot` / `kwh_price_snapshot` on both `billing_batch_items` and `bills`), and blocks (with a clear error) if that month's kWh tariff hasn't been set yet.

## Billing batch lifecycle & safety rules

```
draft → pending_review → changes_requested → pending_review → approved_posted
```
Enforced by a Postgres trigger (`validate_billing_batch_transition`) on `billing_batches`:
- Only the transitions above are allowed.
- Rejecting a batch (`pending_review → changes_requested`) requires a non-empty `manager_note`.
- Any manager decision requires `reviewed_by_user_id` + `reviewed_at`.
- Once a batch is `approved_posted`, both the batch and its `billing_batch_items` become **immutable** (`block_approved_batch_mutation` trigger blocks further insert/update/delete).
- Every meter-reading item requires exactly one counter photo (`counter_image_url`) before it can be approved.
- Approving is a single atomic transaction (`approve_billing_batch()`): a missing kWh tariff, or any item that can't be priced (e.g. a customer with no `subscribed_ampere` on amp-based billing), aborts the whole approval — no partial/wrong bills are ever written.
- `bills` rows are separately protected once written: `block_bill_pricing_mutation` blocks any change to `amount`/`consumption_kwh`/counters/price snapshots and blocks deletion outright, while still allowing `paid_amount`/`remaining_amount`/`status` updates for the payments flow. The one way to change a posted reading is the correction below.

### The manager's check before posting

The manager does not approve the readings one by one. `/manager/approvals/[batchId]` lists only the lines worth a look, with the kWh, last month's kWh and the bill each line gives, and one button posts the bills. A line is listed when:

- a paying customer with a meter consumed **nothing** (unless nothing is what they usually consume),
- the consumption is **3 times more or 3 times less** than the customer's usual, and at least 50 kWh away from it. The usual is the middle value of the customer's last 3 bills,
- the employee asks to **change a fixed monthly amount**,
- the manager **sent the line back** earlier and the employee has answered,
- the bill **cannot be made** (no monthly amount or no ampere on the customer): this stops the posting.

Free customers and monitor meters are never listed: they are not charged and their reading is optional. The three numbers live in `CHECK_RULES` (`apps/web/lib/billing/readings-check.ts`).

From an opened line the manager sees the meter photo and can:

- **correct the counter** (`POST /api/billing/batches/[batchId]/readings`). Only the counter changes; the consumption follows from it and the bill is priced at posting like every other line. Each correction adds a line to the approvals history (`billing_batch_events`),
- **answer an amount change**,
- **send the line back** to the employee with a note.

The page shows the number of bills, the kWh and the total against the month before. Those amounts are worked out by `calculateBillAmount()` (`apps/web/lib/reports/pricing.ts`), the TypeScript mirror of `approve_billing_batch()`: keep the two in sync. Nothing is priced differently: posting still goes through `approve_billing_batch()`.

**Known gap:** there's currently no way to add a missed reading to a batch that's already `approved_posted` — a manager must ensure all readings are in before approving. The corrections below do not cover this: they change a bill that exists, they do not add one.

### Receipt photos

Every payment an employee records needs a photo of the receipt. A photo that is already on a payment of **another customer** is refused, and the message says whose it is. The same customer may use it again. A photo is stored under a name made from its content (`lib/receipts/receipt-upload.ts`), so the same photo always has the same address and is stored once; `POST /api/payments` looks that address up (`lib/receipts/reused-receipt.ts`). A new photo taken of the same paper is a different photo and is not recognised, nor are the photos loaded from the old system, which have other names.

### Corrections after posting

Bills and payments are never edited directly. On a customer's page (`/manager/customers/[customerId]`) the manager can make three corrections. Each one asks for a reason, is done by one database function in one step, and is kept in the `corrections` table (what it was, what it became, why, who, when), which cannot be changed afterwards. `POST /api/manager/corrections`, manager only.

- **A wrong reading**, on the customer's latest bill only (`correct_bill_reading()`). A wrong reading in an earlier month is already made up in the bill that followed, which started from it. The bill is priced again with the prices kept on the bill itself (kWh price, ampere price, rounding), by the rule of `approve_billing_batch()`: the month's price can have changed since, the bill does not. A bill whose amount does not come from the kWh (fixed amount, ampere only, free) keeps its amount; only the reading changes. The discount is the customer's if it is still the one the bill was made with, otherwise the amount taken off stays. If more was already paid than the corrected bill, the extra pays the customer's other unpaid bills, and what is left is kept as an advance for the next bill. A reading already entered for the next month starts from the corrected counter. The screen shows the corrected bill before anything is saved. The counter before can be corrected on a customer's first bill only.
- **A payment recorded in the app** (`correct_payment()`): a new amount, or 0 to cancel it. What it paid is taken back from its bills, then the right amount is applied like any payment (oldest unpaid bill first, the rest as an advance), with the same day, receipt and recorder.
- **What an old-system bill counts as paid** (`correct_bill_paid()`). Payments loaded from the old system were not kept in step with their bills, so they are not corrected: the paid amount is set on the bill, between what was recorded on it in the app and the bill's amount. Bills made in the app do not have this: their paid amount always follows their payments.

`block_bill_pricing_mutation` still refuses every other change to a bill: `correct_bill_reading()` is let through for the length of its own update only.

### Changes to a customer's details

Every save that changes a customer's details (name, number, phone, box, building, status, billing type, ampere, fixed amount, starting counter, discount, a monitor's linked customers) keeps one row in `customer_changes`: what each detail was, what it became, who saved it, when. The server works the differences out from the database, before and after the write (`lib/manager/customer-changes.ts`), for the manager's and the employee's edits and for an amount change the manager accepts while checking a month. The manager reads the list at the bottom of the customer's page. Rows cannot be changed or deleted. If a row cannot be written the save still stands, and the page says the change was not added to the list.

The manager's form sends the ampere only for an ampere billing type and the fixed amount only for fixed-monthly: the values a customer keeps for another billing type are left as they are (the ampere prints on the bill).

## Data model

Core tables (see [`db/schema.sql`](db/schema.sql)):

- `regions`, `monitors`, `billing_types`, `app_users` — reference data
- `ampere_price_tiers`, `monthly_kwh_tariffs` — current pricing config, manager-editable; changes never affect already-approved bills
- `customers` — subscriber records (region, monitor, billing type, `subscribed_ampere`, `fixed_monthly_amount`, free-customer flag)
- `billing_batches` / `billing_batch_items` / `billing_batch_item_reviews` / `billing_batch_events` — the monthly draft→approve workflow and its audit trail
- `bills` — final approved monthly charges per customer (`amount`, `paid_amount`, `remaining_amount`, price snapshots)
- `payments` — cash/other payments applied against bills
- `corrections` — every correction of a posted reading, a payment or a paid amount, with its reason; rows cannot be updated or deleted
- `customer_changes` — every change to a customer's details (name, phone, billing type, ampere, discount…): what changed, when, by whom; rows cannot be updated or deleted
- `qr_collection_logs` — collector scan → employee validation handoff. Confirming a log goes through `validate_qr_collection()`: the payment and the log's status change together or not at all, and dollars are converted at that month's `monthly_kwh_tariffs.usd_rate`
- `generator_monthly_readings` — generator kWh output per month/region, used for loss analysis
- `billing_settings` — one row: bill rounding, and `dollar_rate` (LBP for 1 USD, 87 000 to start with). The dollar rate only shows amounts in dollars on the manager home and the Today page, and measures the "large bill not paid" alert (a bill above 500 USD in Printania, above 50 USD in the other stations, still unpaid after the 10th; the bars are in `apps/web/lib/today/summary.ts`); manager and employee can change it. No bill or payment is calculated with it: a printed bill's USD line and a collector's dollars use the month's own `monthly_kwh_tariffs.usd_rate`

`amp-only` and `both` billing types now exist in `billing_types` seed data alongside `metered`/`fixed-monthly`, matching V1's five categories (`free` is the separate `customers.is_free_customer` flag). The employee entry UI still only exposes `metered`/`fixed-monthly` today — extending it to the other two is a fast-follow, not done in this pass.

### Meter photos

Billing Entry shrinks each meter photo on the device (longest side 1280 px, JPEG, about 0.1–0.2 MB) and sends it by itself as soon as it is picked, to `POST /api/billing/meter-photos`. The file goes to the private Supabase Storage bucket `meter-photos` (created on first use) under `<month>/<region>/<id>.jpg`, and the reading keeps only its address (`/photos/meter/...`) in `counter_image_url`. That address is served by the app to signed-in managers and employees only. A photo that could not be sent stays on the device and is sent again when the page is reopened or the readings are submitted. Readings saved before this change keep their photo inline in the same column and still display.

`db/schema_notes.md` documents the exact V1 (Google Sheets) → V2 (Postgres) table/column mapping used for backfill, and `db/verify_calculation_parity.sql` / `SECURITY_CHECKLIST.md` are the pre-cutover verification and hardening checklists.

## Tech stack

- **Frontend/API**: Next.js 14 (App Router), React 18, TypeScript, Recharts for charts
- **Database**: Supabase Postgres (`@supabase/supabase-js`, `@supabase/ssr`)
- **Deployment**: Vercel

## Layout

- `apps/web` — Next.js app (dev port **3010**)
- `db/` — schema, migrations, seed data, reconciliation SQL
- `scripts/` — guarded maintenance scripts (e.g. counter-image backfill, clearing draft workflow entries)
- `docs/` — architecture notes

## Device check

People sign in at the portal with one password. After it, the portal can ask for one check by the
person's own device (Face ID, fingerprint, or the computer's PIN). This app checks the device's
answer itself and refuses a sign-in that did not pass, **when its switch is on "Required"**.

- **Who:** everyone but the collectors.
- **The switch:** Off / Offered at sign-in / Required, on the portal's Users page. It starts on Off.
- **Someone locked out** (forgotten PIN, new phone): "Unblock" on the portal's Users page. The
  password alone is enough until midnight, and they can set up a device again.
- **Emergency:** in the Supabase SQL editor,
  `update public.portal_device_switch set mode = 'off' where id;`
- **Where it is:** the tables and rules in `db/migrations/022_portal_device_check.sql`, the check in
  `apps/web/lib/device-check.ts`, its routes in `apps/web/app/api/portal/device/`, and the refusal in
  `requireRole()` (`apps/web/lib/auth/require-role.ts`). Every new API route must go through
  `requireRole()`: it is the only place that refuses.

## Employee view

The owner can see this app exactly as an employee does, to try a change: on the portal, **Employee
view**. Until they switch back (or for two hours), the server gives that sign-in an employee's rights
and the screens follow; a yellow line at the bottom says so. What is saved meanwhile is real.

- **Who:** only the portal's owner account, on the browser where they switched. Their role in
  `app_users` is never changed.
- **Where it is:** the table and rules in `db/migrations/023_employee_view.sql`; the rights in
  `requireRole()` (`apps/web/lib/auth/require-role.ts`), which answers `role: "employee"`; the screens
  in `apps/web/lib/auth/screen-role.ts`. A new API route must take the role from `requireRole()`, and a
  new screen from `screenRole()`.

## Local setup

```bash
cd apps/web
cp .env.example .env.local   # fill in Supabase values
npm install
npm run dev
```

Open http://localhost:3010

There is no staging database. If `.env.local` points at the production Supabase project, everything you do locally reads and writes real data.

## Deploy

Deploy `apps/web` as the Vercel project root, or set Root Directory to `apps/web` in Vercel.

Work on a branch and open a pull request into `main`. The [checks](TESTING.md) must pass before merging, and merging deploys production (https://electricity.station-aoun.com; the old address `station-v2.vercel.app` only redirects to it). No other branch is deployed. The page footer shows which version, commit and environment a tab is running.

Database migrations are applied by hand (`psql` or the Supabase SQL editor), in numeric order. With no staging copy, take a backup first.

## Project status / milestones

1. Workspace + architecture
2. Database schema and migrations
3. Role-aware Next.js routes
4. Billing draft / review / approve
5. Reports and loss analysis
6. Sheets backfill and reconciliation
7. Progressive cutover to Postgres

This is an active rebuild — some screens (e.g. pricing settings, billing entry) are still design-first prototypes with local state rather than fully wired to Postgres. See `docs/ARCHITECTURE.md` and `SECURITY_CHECKLIST.md` before any production cutover.
