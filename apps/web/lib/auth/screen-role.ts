import type { SupabaseClient, User } from "@supabase/supabase-js";

// Which role the screens follow: which pages open, and where a person lands. Browser code. It
// only decides what is shown: what a person may read or save is decided by the server, in
// requireRole().

export type ScreenRole = {
  role: string;
  /** The person may use "Employee view" (the portal's owner account only). */
  mayView: boolean;
  /** When the employee view this sign-in is in ends; null when it is not in it. */
  viewUntil: string | null;
};

/** The role written on the sign-in itself. */
export function accountRole(user: User | null): string {
  return (
    (user?.user_metadata?.role as string | undefined) ??
    (user?.app_metadata?.role as string | undefined) ??
    "employee"
  );
}

/**
 * The same, or "employee" for the owner in "Employee view" (db/migrations/023_employee_view.sql).
 * Only a manager can be in it, so nobody else is asked. A database that does not have it yet
 * answers an error: then nobody is in it.
 */
export async function screenRole(supabase: SupabaseClient, user: User): Promise<ScreenRole> {
  const role = accountRole(user);
  if (role !== "manager") return { role, mayView: false, viewUntil: null };
  const { data, error } = await supabase.rpc("portal_employee_view");
  const view = error ? null : (data as { may?: boolean; until?: string | null } | null);
  const mayView = view?.may === true;
  const viewUntil = mayView ? (view?.until ?? null) : null;
  return { role: viewUntil ? "employee" : role, mayView, viewUntil };
}
