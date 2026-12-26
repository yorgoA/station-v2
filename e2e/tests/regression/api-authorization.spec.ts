import { test, expect, request as pwRequest } from "@playwright/test";
import { authFile, bypassHeaders } from "../helpers";

/**
 * Automates the exact questions from the security review: is the API open to
 * anyone, and can one role see data/actions meant for another? Every case
 * here is grounded in an actual requireRole([...]) call in the API routes --
 * see app/api/**\/route.ts.
 */

const baseURL = process.env.E2E_BASE_URL;

async function contextFor(role: "manager" | "employee" | "collector") {
  return pwRequest.newContext({
    baseURL,
    storageState: authFile(role),
    extraHTTPHeaders: bypassHeaders()
  });
}

/** An id no month of readings has: these checks never reach real data. */
const NO_SUCH_BATCH = "00000000-0000-4000-8000-000000000000";
/** A correction of a bill that does not exist: refused on the role alone, before anything is read or written. */
const NO_SUCH_CORRECTION = { kind: "paid_amount", billId: NO_SUCH_BATCH, paid: 0, reason: "access check" };

test.describe("unauthenticated", () => {
  test("GET /api/customers is rejected without a session", async ({ request }) => {
    const res = await request.get("/api/customers");
    expect(res.status()).toBe(401);
  });

  test("GET /api/today is rejected without a session", async ({ request }) => {
    const res = await request.get("/api/today");
    expect(res.status()).toBe(401);
  });

  test("GET /api/manager/month is rejected without a session", async ({ request }) => {
    const res = await request.get("/api/manager/month");
    expect(res.status()).toBe(401);
  });

  test("GET /api/settings/dollar-rate is rejected without a session", async ({ request }) => {
    const res = await request.get("/api/settings/dollar-rate");
    expect(res.status()).toBe(401);
  });

  for (const list of ["bills", "payments", "loss"]) {
    test(`GET /api/manager/${list} is rejected without a session`, async ({ request }) => {
      const res = await request.get(`/api/manager/${list}`);
      expect(res.status()).toBe(401);
    });
  }

  test("the manager's check of the readings is rejected without a session", async ({ request }) => {
    const res = await request.get(`/api/billing/batches/${NO_SUCH_BATCH}/check`);
    expect(res.status()).toBe(401);
  });

  test("correcting a reading is rejected without a session", async ({ request }) => {
    const res = await request.post(`/api/billing/batches/${NO_SUCH_BATCH}/readings`, {
      data: { itemId: NO_SUCH_BATCH, newCounter: 1 }
    });
    expect(res.status()).toBe(401);
  });

  test("a customer's bills and payments are rejected without a session", async ({ request }) => {
    const res = await request.get(`/api/manager/customers/${NO_SUCH_BATCH}/account`);
    expect(res.status()).toBe(401);
  });

  test("correcting a bill or a payment is rejected without a session", async ({ request }) => {
    const res = await request.post("/api/manager/corrections", { data: NO_SUCH_CORRECTION });
    expect(res.status()).toBe(401);
  });
});

test.describe("role boundaries", () => {
  test("employee cannot read manager-only pricing settings", async () => {
    const ctx = await contextFor("employee");
    const res = await ctx.get("/api/settings/pricing");
    expect(res.status()).toBe(403);
    await ctx.dispose();
  });

  test("collector cannot list manager accounts", async () => {
    const ctx = await contextFor("collector");
    const res = await ctx.get("/api/settings/accounts");
    expect(res.status()).toBe(403);
    await ctx.dispose();
  });

  for (const list of ["bills", "payments", "loss"]) {
    for (const role of ["employee", "collector"] as const) {
      test(`${role} cannot read the manager's ${list} list`, async () => {
        const ctx = await contextFor(role);
        const res = await ctx.get(`/api/manager/${list}`);
        expect(res.status()).toBe(403);
        await ctx.dispose();
      });
    }
  }

  for (const role of ["employee", "collector"] as const) {
    test(`${role} cannot open the manager's check of the readings`, async () => {
      const ctx = await contextFor(role);
      const res = await ctx.get(`/api/billing/batches/${NO_SUCH_BATCH}/check`);
      expect(res.status()).toBe(403);
      await ctx.dispose();
    });

    // Refused on the role alone, before anything is read or written.
    test(`${role} cannot correct a reading`, async () => {
      const ctx = await contextFor(role);
      const res = await ctx.post(`/api/billing/batches/${NO_SUCH_BATCH}/readings`, {
        data: { itemId: NO_SUCH_BATCH, newCounter: 1 }
      });
      expect(res.status()).toBe(403);
      await ctx.dispose();
    });

    test(`${role} cannot open a customer's bills and payments as the manager sees them`, async () => {
      const ctx = await contextFor(role);
      const res = await ctx.get(`/api/manager/customers/${NO_SUCH_BATCH}/account`);
      expect(res.status()).toBe(403);
      await ctx.dispose();
    });

    test(`${role} cannot correct a bill or a payment`, async () => {
      const ctx = await contextFor(role);
      const res = await ctx.post("/api/manager/corrections", { data: NO_SUCH_CORRECTION });
      expect(res.status()).toBe(403);
      await ctx.dispose();
    });
  }

  test("employee cannot read the manager's month at a glance", async () => {
    const ctx = await contextFor("employee");
    const res = await ctx.get("/api/manager/month");
    expect(res.status()).toBe(403);
    await ctx.dispose();
  });

  test("employee cannot read the generator kWh (manager-only)", async () => {
    const ctx = await contextFor("employee");
    const res = await ctx.get("/api/reports/generator-readings?region=mrah");
    expect(res.status()).toBe(403);
    await ctx.dispose();
  });

  test("employee cannot read the owner's Today figures", async () => {
    const ctx = await contextFor("employee");
    const res = await ctx.get("/api/today");
    expect(res.status()).toBe(403);
    await ctx.dispose();
  });

  test("collector cannot read the owner's Today figures", async () => {
    const ctx = await contextFor("collector");
    const res = await ctx.get("/api/today");
    expect(res.status()).toBe(403);
    await ctx.dispose();
  });

  // Read only: changing the rate is not tried here, there is only one database.
  test("collector cannot read the station's dollar rate", async () => {
    const ctx = await contextFor("collector");
    const res = await ctx.get("/api/settings/dollar-rate");
    expect(res.status()).toBe(403);
    await ctx.dispose();
  });
});

test.describe("positive controls (should succeed)", () => {
  test("manager can read pricing settings", async () => {
    const ctx = await contextFor("manager");
    const res = await ctx.get("/api/settings/pricing");
    expect(res.status()).toBe(200);
    await ctx.dispose();
  });

  test("employee can read the shared customers list", async () => {
    const ctx = await contextFor("employee");
    const res = await ctx.get("/api/customers?view=customers");
    expect(res.status()).toBe(200);
    await ctx.dispose();
  });

  test("collector can read the shared customers list", async () => {
    const ctx = await contextFor("collector");
    const res = await ctx.get("/api/customers?view=customers");
    expect(res.status()).toBe(200);
    await ctx.dispose();
  });

  test("employee can read the station's dollar rate", async () => {
    const ctx = await contextFor("employee");
    const res = await ctx.get("/api/settings/dollar-rate");
    expect(res.status()).toBe(200);
    expect((await res.json()).rate).toBeGreaterThan(0);
    await ctx.dispose();
  });

  test("manager can read the monitors view used by /manager/monitors", async () => {
    const ctx = await contextFor("manager");
    const res = await ctx.get("/api/customers?view=monitors&month=2026-08");
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.customers)).toBe(true);
    await ctx.dispose();
  });

  test("manager can read the Today figures shown on /today", async () => {
    const ctx = await contextFor("manager");
    const res = await ctx.get("/api/today");
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(typeof body.cash.todayTotal).toBe("number");
    expect(Array.isArray(body.alerts)).toBe(true);
    await ctx.dispose();
  });
});

test.describe("manager home and /today agree", () => {
  // Read-only. "Billed" and the kWh do not move when a payment comes in between
  // the two requests, so they are the figures compared.
  test("the month at a glance shows the month and the figures of /today", async () => {
    const ctx = await contextFor("manager");
    const [monthRes, todayRes] = await Promise.all([ctx.get("/api/manager/month"), ctx.get("/api/today")]);
    expect(monthRes.status()).toBe(200);
    expect(todayRes.status()).toBe(200);
    const month = await monthRes.json();
    const today = await todayRes.json();
    expect(Array.isArray(month.alerts)).toBe(true);
    expect(Array.isArray(month.generator)).toBe(true);
    // Both screens show dollars at the same rate.
    expect(month.dollarRate).toBeGreaterThan(0);
    expect(month.dollarRate).toBe(today.dollarRate);
    if (today.bills.monthKey) {
      expect(month.monthKey).toBe(today.bills.monthKey);
      expect(month.bills.billed).toBe(today.bills.billed);
      expect(month.bills.billCount).toBe(today.bills.billCount);
      expect(month.energy.payingKwh).toBe(today.energy.payingKwh);
      expect(month.energy.freeKwh).toBe(today.energy.freeKwh);
    }
    await ctx.dispose();
  });

  // Read-only. Limited to one station, /today shows that station's share of the same rows.
  test("the stations of /today add up to the page of all of them", async () => {
    const ctx = await contextFor("manager");
    const all = await (await ctx.get("/api/today")).json();
    expect(all.region).toBe("all");
    expect(all.regions.length).toBeGreaterThan(0);
    let billed = 0;
    let billCount = 0;
    for (const station of all.regions as Array<{ code: string }>) {
      const res = await ctx.get(`/api/today?region=${station.code}`);
      expect(res.status()).toBe(200);
      const one = await res.json();
      expect(one.region).toBe(station.code);
      // One station, so one bar for what counts as a large bill.
      expect(one.lateLargeBills.thresholds).toHaveLength(1);
      billed += one.bills.billed;
      billCount += one.bills.billCount;
    }
    expect(billCount).toBe(all.bills.billCount);
    expect(Math.abs(billed - all.bills.billed)).toBeLessThan(1);
    // A station the app does not know shows every station.
    const unknown = await (await ctx.get("/api/today?region=no-such-station")).json();
    expect(unknown.region).toBe("all");
    await ctx.dispose();
  });

  test("the generator kWh is read from the server, not from the browser", async () => {
    const ctx = await contextFor("manager");
    const res = await ctx.get("/api/reports/generator-readings?region=mrah");
    expect(res.status()).toBe(200);
    expect(Array.isArray((await res.json()).readings)).toBe(true);
    await ctx.dispose();
  });
});

test.describe("the lists add up to the numbers of the manager home", () => {
  // Read-only. A list is opened by tapping a number, so its total is that number.
  // "Billed", the count of bills and the kWh do not move when a payment comes in
  // between the requests; the paid and unpaid amounts are compared inside one answer.
  const sum = (values: number[]) => Math.round(values.reduce((total, value) => total + value, 0) * 100) / 100;

  test("Bills: the month's bills add up to Billed", async () => {
    const ctx = await contextFor("manager");
    const month = await (await ctx.get("/api/manager/month")).json();
    const res = await ctx.get(`/api/manager/bills?month=${month.monthKey}`);
    expect(res.status()).toBe(200);
    const list = await res.json();
    expect(list.monthKey).toBe(month.monthKey);
    expect(list.view).toBe("month");
    expect(list.rows.length).toBe(month.bills.billCount);
    expect(sum(list.rows.map((row: { billed: number }) => row.billed))).toBe(month.bills.billed);
    await ctx.dispose();
  });

  test("Bills: the older view only holds earlier bills that are not fully paid", async () => {
    const ctx = await contextFor("manager");
    const res = await ctx.get("/api/manager/bills?view=older");
    expect(res.status()).toBe(200);
    const list = await res.json();
    expect(list.view).toBe("older");
    for (const row of list.rows as Array<{ monthKey: string; remaining: number }>) {
      expect(row.monthKey < list.monthKey).toBe(true);
      expect(row.remaining).toBeGreaterThan(0);
    }
    await ctx.dispose();
  });

  test("Payments: the list explains its difference with what the bills count as paid", async () => {
    const ctx = await contextFor("manager");
    const res = await ctx.get("/api/manager/payments");
    expect(res.status()).toBe(200);
    const list = await res.json();
    const { received, collectedOnBills, overBills, paidWithoutPayment } = list.check;
    expect(sum(list.rows.map((row: { amount: number }) => row.amount))).toBe(received);
    // Received, less what is above the bills, plus what was counted with no payment kept.
    expect(Math.abs(received - overBills.amount + paidWithoutPayment.amount - collectedOnBills)).toBeLessThan(
      1
    );
    await ctx.dispose();
  });

  test("Loss and monitors: the regions add up to the energy of the manager home", async () => {
    const ctx = await contextFor("manager");
    const month = await (await ctx.get("/api/manager/month")).json();
    const res = await ctx.get(`/api/manager/loss?month=${month.monthKey}`);
    expect(res.status()).toBe(200);
    const list = await res.json();
    expect(list.energy.payingKwh).toBe(month.energy.payingKwh);
    expect(list.energy.freeKwh).toBe(month.energy.freeKwh);
    const regions = list.energy.byRegion as Array<{ payingKwh: number; freeKwh: number }>;
    expect(Math.abs(sum(regions.map((region) => region.payingKwh)) - list.energy.payingKwh)).toBeLessThan(1);
    expect(Math.abs(sum(regions.map((region) => region.freeKwh)) - list.energy.freeKwh)).toBeLessThan(1);
    // Free customers listed one by one: the same energy as "Given free".
    const listed = sum((list.freeCustomers as Array<{ kwh: number }>).map((row) => row.kwh));
    expect(Math.abs(listed - list.energy.freeKwh)).toBeLessThan(1);
    await ctx.dispose();
  });
});

test.describe("error handling", () => {
  test("a 500 never leaks raw error text to the client", async () => {
    // Malformed month key -- exercises a real code path without depending on
    // a specific failure; if the route 500s, the body must be the generic
    // message, not a raw Postgres/driver error string.
    const ctx = await contextFor("manager");
    const res = await ctx.get("/api/customers?view=monitors&month=not-a-month");
    if (res.status() >= 500) {
      const body = await res.json();
      expect(body.error).toBe("Something went wrong. Please try again.");
    }
    await ctx.dispose();
  });
});
