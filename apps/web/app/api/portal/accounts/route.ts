import { NextResponse } from "next/server";
import { requireRole } from "../../../../lib/auth/require-role";
import { POST as createAccount } from "../../settings/accounts/route";

// The portal's "Users" page adds one person to several apps in one go. It talks to this route
// from the manager's browser, with the manager's own session (the cookie shared on the company
// domain), so the rules are the same as in Settings -> Accounts: manager only.
//
//   GET   may this person add accounts here, and which roles?
//   POST  add an account: { name, email, role, password }
//
// Only pages of the portal (NEXT_PUBLIC_PORTAL_URL) may call it; a browser refuses any other site.

const PORTAL_ORIGIN = (process.env.NEXT_PUBLIC_PORTAL_URL ?? "").replace(/\/+$/, "");

const ROLES = [
  { value: "employee", label: "Employee" },
  { value: "collector", label: "Collector" },
  { value: "manager", label: "Manager" },
  { value: "owner", label: "Owner (Today page only)" }
];

function fromPortal(request: Request) {
  return PORTAL_ORIGIN !== "" && request.headers.get("origin") === PORTAL_ORIGIN;
}

function corsHeaders(request: Request) {
  const headers = new Headers({ Vary: "Origin", "Cache-Control": "no-store" });
  if (fromPortal(request)) {
    headers.set("Access-Control-Allow-Origin", PORTAL_ORIGIN);
    headers.set("Access-Control-Allow-Credentials", "true");
    headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Content-Type");
    headers.set("Access-Control-Max-Age", "600");
  }
  return headers;
}

/** The same answer, readable by the portal's page. */
async function forPortal(request: Request, response: Response) {
  const headers = corsHeaders(request);
  headers.set("Content-Type", "application/json");
  return new NextResponse(await response.text(), { status: response.status, headers });
}

const refused = (request: Request) =>
  NextResponse.json({ error: "Not allowed from this site." }, { status: 403, headers: corsHeaders(request) });

export async function OPTIONS(request: Request) {
  return new NextResponse(null, { status: fromPortal(request) ? 204 : 403, headers: corsHeaders(request) });
}

export async function GET(request: Request) {
  if (!fromPortal(request)) return refused(request);
  const auth = await requireRole(["manager"]);
  if ("response" in auth) return forPortal(request, auth.response);
  return NextResponse.json({ roles: ROLES, minPassword: 8 }, { headers: corsHeaders(request) });
}

export async function POST(request: Request) {
  if (!fromPortal(request)) return refused(request);

  let body: { name?: unknown; email?: unknown; role?: unknown; password?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "The request could not be read." },
      { status: 400, headers: corsHeaders(request) }
    );
  }

  // Settings -> Accounts does the work (and checks the manager), so both ways in keep one set of rules.
  const response = await createAccount(
    new Request(request.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: body.name,
        email: body.email,
        role: body.role,
        password: body.password
      })
    })
  );
  return forPortal(request, response);
}
