import { requireRole } from "../../../../lib/auth/require-role";
import { deviceMode, devicesByAccount, isExempt } from "../../../../lib/device-check";
import { forPortal, fromPortal, handlerRequest, preflight, refused, reply } from "../../../../lib/portal-api";
import { GET as listAccounts, POST as createAccount } from "../../settings/accounts/route";

// The portal's "Users" page manages the accounts of every app from one place. Same rules as
// Settings -> Accounts here: manager only, and that page's own handlers do the work, so both
// ways in keep one set of rules (see lib/portal-api.ts).
//
//   GET   the accounts, and what the manager may do with them. With the device check (the
//         person's own phone or computer answers after the password, lib/device-check.ts):
//         `deviceCheck` is the switch, and each account says how many devices it has set up
//         (null: this account is never asked) and until when it is unblocked.
//   POST  add an account: { name, email, role, password }
//
// One account: see [id]/route.ts.

// The names shown on the portal. They follow what the role may do, so a role with the same
// limits has the same name in every app: here "manager" does everything and "owner" only opens
// the Today page. The first one is what the portal proposes for a new account.
const ROLES = [
  { value: "employee", label: "Employee" },
  { value: "collector", label: "Collector" },
  { value: "owner", label: "Monitor (look only)" },
  { value: "manager", label: "Owner (full access)" }
];

type ListedAccount = { id: string; email: string; displayName: string; role: string; isActive: boolean };

export const OPTIONS = preflight;

export async function GET(request: Request) {
  if (!fromPortal(request)) return refused(request);
  const auth = await requireRole(["manager"]);
  if ("response" in auth) return forPortal(request, auth.response);

  const listed = await listAccounts();
  if (!listed.ok) return forPortal(request, listed);
  const { accounts } = (await listed.json()) as { accounts: ListedAccount[] };

  // A database that has not had migration 022 yet has no device check: then nothing is said of it.
  const [devices, mode] = await Promise.all([
    devicesByAccount().catch(() => null),
    deviceMode().catch(() => null)
  ]);
  const deviceCheck = devices && mode ? { devices, mode } : null;

  return reply(request, {
    roles: ROLES,
    allRoles: ROLES,
    minPassword: 8,
    canRemove: true,
    me: auth.actor.email.toLowerCase(),
    ...(deviceCheck ? { deviceCheck: { mode: deviceCheck.mode } } : {}),
    accounts: accounts
      // A disabled account cannot use the app: it is not shown as having access.
      .filter((account) => account.isActive && account.email)
      .map((account) => ({
        id: account.id,
        email: account.email.toLowerCase(),
        name: account.displayName,
        role: account.role,
        ...(deviceCheck
          ? {
              devices: isExempt(account.role) ? null : (deviceCheck.devices.get(account.id)?.devices ?? 0),
              unblockedUntil: deviceCheck.devices.get(account.id)?.unblockedUntil ?? null
            }
          : {})
      }))
  });
}

export async function POST(request: Request) {
  if (!fromPortal(request)) return refused(request);

  let body: { name?: unknown; email?: unknown; role?: unknown; password?: unknown };
  try {
    body = await request.json();
  } catch {
    return reply(request, { error: "The request could not be read." }, 400);
  }

  const response = await createAccount(
    handlerRequest(request, "POST", {
      fullName: body.name,
      email: body.email,
      role: body.role,
      password: body.password
    })
  );
  return forPortal(request, response);
}
