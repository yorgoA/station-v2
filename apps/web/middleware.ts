import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { buildCsp } from "./lib/csp";
import { apiRateLimiter } from "./lib/rate-limit";

/**
 * Bare (non-role-prefixed) routes whose page.tsx still exists but is meant to be
 * reached only via its role-prefixed path (/employee/billing/entry re-exports
 * /billing/entry, and so on for preview and print). AppShell's client-side role
 * gate only restricts paths under /manager, /employee, /collector — a bare path
 * like /billing/entry falls into its ungated "general" zone, so without this
 * redirect any authenticated user of any role could open it directly.
 * Routes whose page.tsx was deleted (old /customers, /payments, /settings,
 * /reports/*, /dashboard, /billing/approvals) don't need an entry here: they
 * 404 on their own.
 */
const legacyRoutes = new Set(["/billing/entry", "/billing/preview", "/billing/print"]);

/**
 * Lets a page through with this request's Content-Security-Policy (lib/csp.ts):
 * a fresh, unguessable nonce for every request. Next.js reads the nonce from
 * the request's copy of the header and puts it on its own scripts; the browser
 * gets the same header and refuses any script without it.
 */
function pageWithCsp(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const csp = buildCsp(nonce);

  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Applies to every API route, not just login -- login itself goes straight
  // from the browser to Supabase Auth (see app/login/page.tsx) and never
  // touches this server, so Supabase's own rate limiting covers that request;
  // this covers everything our own server does handle.
  if (pathname.startsWith("/api/")) {
    if (apiRateLimiter) {
      const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? request.ip ?? "unknown";
      // Fail open: an unreachable limiter must not take the whole API down with it.
      // Authentication and role checks still run in each route.
      try {
        const { success, reset } = await apiRateLimiter.limit(ip);
        if (!success) {
          return NextResponse.json(
            { error: "Too many requests. Please slow down and try again shortly." },
            {
              status: 429,
              headers: { "Retry-After": Math.max(1, Math.ceil((reset - Date.now()) / 1000)).toString() }
            }
          );
        }
      } catch (error) {
        console.error("Rate limiter unavailable; request allowed without a limit.", error);
      }
    }
    return NextResponse.next();
  }

  // Bare list routes above, plus the dynamic print-detail route
  // (/billing/print/<batchId>), reachable only via /employee/billing/print/<id>.
  if (legacyRoutes.has(pathname) || pathname.startsWith("/billing/print/")) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  return pageWithCsp(request);
}

// Every page and every API route; not the files Next.js serves as they are, nor pictures and
// the home-screen manifest.
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|webmanifest)$).*)"]
};
