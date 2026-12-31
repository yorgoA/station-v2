import { NextResponse } from "next/server";
import { serverError } from "../../../lib/api/server-error";
import { fetchAll } from "../../../lib/supabase/fetch-all";
import { createSupabaseAdminClient } from "../../../lib/supabase/server-admin";
import { requireRole } from "../../../lib/auth/require-role";
import { findOtherCustomerWithReceipt } from "../../../lib/receipts/reused-receipt";
import { DEFAULT_STATION_CODE, type StationCode } from "../../../lib/constants/stations";

type CreatePaymentBody = {
  /** Made by the form for each entry, so a retry cannot record the money twice. */
  requestId: string;
  customerId: string;
  amount: number;
  /** Day the money was received, "YYYY-MM-DD". */
  receivedOn: string;
  receiptImageUrl?: string;
};

/** First day of the month after "YYYY-MM" ("2026-12" -> "2027-01-01"). */
function nextMonthStart(monthKey: string) {
  const [year, month] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
}

export async function GET(request: Request) {
  try {
    const auth = await requireRole(["manager", "employee"]);
    if ("response" in auth) return auth.response;

    const { searchParams } = new URL(request.url);
    const region = searchParams.get("region");
    const month = searchParams.get("month");
    const supabase = createSupabaseAdminClient();

    const { data, error } = await fetchAll((from, to) => {
      let query = supabase
        .from("payments")
        .select(
          "id, amount, payment_date, received_on, is_advance, receipt_image_url, customers!inner(id, full_name, regions!inner(code))"
        )
        .order("payment_date", { ascending: false })
        .order("id");

      if (month && month !== "all")
        query = query.gte("payment_date", `${month}-01`).lt("payment_date", nextMonthStart(month));
      if (region && region !== "all") query = query.eq("customers.regions.code", region);
      return query.range(from, to);
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    const readRegion = (value: { code: string } | Array<{ code: string }> | null | undefined) => {
      if (Array.isArray(value)) return value[0] ?? null;
      return value ?? null;
    };
    const readCustomer = (
      value:
        | { id: string; full_name: string; regions?: { code: string } | Array<{ code: string }> | null }
        | Array<{
            id: string;
            full_name: string;
            regions?: { code: string } | Array<{ code: string }> | null;
          }>
        | null
    ) => {
      if (Array.isArray(value)) return value[0] ?? null;
      return value;
    };

    const payments = (data ?? []).map((row) => {
      const customer = readCustomer(
        row.customers as
          | { id: string; full_name: string; regions?: { code: string } | Array<{ code: string }> | null }
          | Array<{
              id: string;
              full_name: string;
              regions?: { code: string } | Array<{ code: string }> | null;
            }>
          | null
      );
      return {
        id: row.id,
        customerId: customer?.id ?? "",
        customerName: customer?.full_name ?? "-",
        region: (readRegion(customer?.regions)?.code as StationCode | undefined) ?? DEFAULT_STATION_CODE,
        amount: Number(row.amount),
        date: row.payment_date,
        receivedOn: row.received_on ?? "",
        isAdvance: Boolean(row.is_advance),
        receipt: row.receipt_image_url ?? "-"
      };
    });

    return NextResponse.json({ payments });
  } catch (error) {
    return serverError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireRole(["manager", "employee"]);
    if ("response" in auth) return auth.response;

    const body = (await request.json()) as CreatePaymentBody;
    const isUuid = (value: unknown) => typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value);
    if (!isUuid(body.customerId) || !isUuid(body.requestId)) {
      return NextResponse.json({ error: "Invalid payment payload." }, { status: 400 });
    }
    if (!Number.isFinite(body.amount) || body.amount <= 0) {
      return NextResponse.json({ error: "Payment amount must be greater than 0." }, { status: 400 });
    }
    // One day of margin: the station can already be on the next day while the server (UTC) is not.
    const latest = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.receivedOn ?? "") || body.receivedOn > latest) {
      return NextResponse.json({ error: "Enter the day the money was received." }, { status: 400 });
    }
    if (!body.receiptImageUrl) {
      return NextResponse.json({ error: "A receipt image is required." }, { status: 400 });
    }

    const supabase = createSupabaseAdminClient();
    const usedFor = await findOtherCustomerWithReceipt(supabase, body.receiptImageUrl, body.customerId);
    if (usedFor) {
      return NextResponse.json(
        {
          error: `Payment not recorded: this photo was already used for ${usedFor.full_name} (${usedFor.customer_number}). Take a photo of this customer's own receipt.`
        },
        { status: 409 }
      );
    }

    // Pays the oldest unpaid bills first and keeps any extra as an advance for the
    // next bill -- see record_customer_payment() in db/schema.sql.
    const { data, error } = await supabase.rpc("record_customer_payment", {
      p_customer_id: body.customerId,
      p_amount: body.amount,
      p_received_on: body.receivedOn,
      p_method: "employee_manual",
      p_receipt_image_url: body.receiptImageUrl,
      p_notes: null,
      p_actor_user_id: auth.actor.appUserId,
      p_group_id: body.requestId
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

    return NextResponse.json({ ok: true, result: data });
  } catch (error) {
    return serverError(error);
  }
}
