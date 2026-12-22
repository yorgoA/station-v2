import { NextResponse } from "next/server";
import { serverError } from "../../../../lib/api/server-error";
import { requireRole } from "../../../../lib/auth/require-role";
import { MeterPhotoRejectedError, saveMeterPhoto } from "../../../../lib/billing/meter-photo-storage";
import {
  METER_PHOTO_UPLOAD_LIMIT_BYTES,
  isMonthKey,
  isRegionCode
} from "../../../../lib/billing/meter-photos";
import { createSupabaseAdminClient } from "../../../../lib/supabase/server-admin";

/**
 * Saves ONE meter photo and answers with the address to keep on the reading.
 * Billing Entry sends each photo here on its own, as soon as it is picked, so
 * the month's submission carries addresses only and stays small.
 */
export async function POST(request: Request) {
  try {
    const auth = await requireRole(["manager", "employee"]);
    if ("response" in auth) return auth.response;

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return NextResponse.json({ error: "No photo was received." }, { status: 400 });
    }
    const monthKey = form.get("month");
    const regionCode = form.get("region");
    const file = form.get("file");
    if (!isMonthKey(monthKey) || !isRegionCode(regionCode)) {
      return NextResponse.json({ error: "The month or the region is missing." }, { status: 400 });
    }
    if (!(file instanceof Blob) || file.size === 0) {
      return NextResponse.json({ error: "No photo was received." }, { status: 400 });
    }
    if (file.size > METER_PHOTO_UPLOAD_LIMIT_BYTES) {
      return NextResponse.json(
        { error: "This photo is too large. Reload the page and attach it again." },
        { status: 413 }
      );
    }

    try {
      const saved = await saveMeterPhoto(createSupabaseAdminClient(), {
        monthKey,
        regionCode,
        bytes: Buffer.from(await file.arrayBuffer())
      });
      return NextResponse.json({ ok: true, ref: saved.ref });
    } catch (error) {
      if (error instanceof MeterPhotoRejectedError) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      throw error;
    }
  } catch (error) {
    return serverError(error);
  }
}
