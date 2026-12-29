import { NextResponse } from "next/server";
import { caller } from "./device-check";

// Shared by the routes under /api/portal: the portal's "Users" page calls them from the manager's
// browser, with the manager's own session (the cookie shared on the company domain). Only pages
// of the portal (NEXT_PUBLIC_PORTAL_URL) may call them; a browser refuses any other site.

const PORTAL_ORIGIN = (process.env.NEXT_PUBLIC_PORTAL_URL ?? "").replace(/\/+$/, "");

export function fromPortal(request: Request) {
  return PORTAL_ORIGIN !== "" && request.headers.get("origin") === PORTAL_ORIGIN;
}

export function corsHeaders(request: Request) {
  const headers = new Headers({ Vary: "Origin", "Cache-Control": "no-store" });
  if (fromPortal(request)) {
    headers.set("Access-Control-Allow-Origin", PORTAL_ORIGIN);
    headers.set("Access-Control-Allow-Credentials", "true");
    headers.set("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Content-Type");
    headers.set("Access-Control-Max-Age", "600");
  }
  return headers;
}

/** An answer the portal's page is allowed to read. */
export function reply(request: Request, body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: corsHeaders(request) });
}

/** The answer of one of the app's own handlers, made readable by the portal's page. */
export async function forPortal(request: Request, response: Response) {
  const headers = corsHeaders(request);
  headers.set("Content-Type", "application/json");
  return new NextResponse(await response.text(), { status: response.status, headers });
}

/** The browser's question before the real request ("may the portal call this?"). */
export function preflight(request: Request) {
  return new NextResponse(null, { status: fromPortal(request) ? 204 : 403, headers: corsHeaders(request) });
}

export function refused(request: Request) {
  return reply(request, { error: "Not allowed from this site." }, 403);
}

/**
 * The person making the request, for the device check (/api/portal/device): anyone signed in,
 * whether or not their session passed the check yet. Or the refusal to send back.
 */
export async function portalCaller(request: Request) {
  if (!fromPortal(request)) return { refusal: refused(request) };
  const person = await caller();
  if (!person) return { refusal: reply(request, { error: "Not signed in." }, 401) };
  return { person };
}

/** The message of an error thrown by lib/device-check.ts (it only throws messages for people). */
export function problem(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

/** A JSON request for one of the app's own handlers. */
export function handlerRequest(request: Request, method: string, body?: unknown) {
  return new Request(request.url, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}
