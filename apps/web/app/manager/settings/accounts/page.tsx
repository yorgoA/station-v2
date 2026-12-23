import Link from "next/link";
import { redirect } from "next/navigation";
import { PORTAL_USERS_URL } from "../../../../lib/portal";

// Accounts are managed on the portal's Users page, for every app at once (it works through
// /api/portal/accounts, which uses the handlers under /api/settings/accounts). This address
// stays so old links lead there.
export default function ManagerAccountsSettingsPage() {
  if (PORTAL_USERS_URL) redirect(PORTAL_USERS_URL);

  return (
    <main style={{ padding: 24 }}>
      <h1>Accounts</h1>
      <p className="muted">
        Accounts are managed on the portal&apos;s Users page. No portal address is set for this copy of the
        app.
      </p>
      <Link href="/manager/settings">Back to Settings</Link>
    </main>
  );
}
