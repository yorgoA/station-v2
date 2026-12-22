import { NextResponse } from "next/server";
import { serverError } from "../../../../lib/api/server-error";
import { requireRole } from "../../../../lib/auth/require-role";
import { readMeterPhoto } from "../../../../lib/billing/meter-photo-storage";
import { parseMeterPhotoPath } from "../../../../lib/billing/meter-photos";
import { createSupabaseAdminClient } from "../../../../lib/supabase/server-admin";

type Context = { params: { path: string[] } };

/**
 * Shows one stored meter photo to a signed-in manager or employee. The photos
 * sit in a private bucket, so this is the only way to see one.
 *
 * The address of a photo never shows a different picture, which is why the
 * browser may keep its copy for good.
 */
export async function GET(_request: Request, context: Context) {
  try {
    const auth = await requireRole(["manager", "employee"]);
    if ("response" in auth) return auth.response;

    const location = parseMeterPhotoPath((context.params.path ?? []).join("/"));
    if (!location) return NextResponse.json({ error: "Photo not found." }, { status: 404 });

    const bytes = await readMeterPhoto(createSupabaseAdminClient(), location.path);
    if (!bytes) return NextResponse.json({ error: "Photo not found." }, { status: 404 });

    return new NextResponse(bytes, {
      status: 200,
      headers: {
        "Content-Type": "image/jpeg",
        "Content-Length": String(bytes.byteLength),
        "Cache-Control": "private, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff"
      }
    });
  } catch (error) {
    return serverError(error);
  }
}
