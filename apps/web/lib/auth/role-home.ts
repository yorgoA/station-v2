/**
 * Roles an account can have, and the page each one lands on after signing in.
 * No server imports here: the login page and AppShell (client code) and the
 * accounts API (server code) all read from this one list.
 */
export const ACCOUNT_ROLES: readonly string[] = ["manager", "employee", "collector", "owner"];

export type AccountRole = "manager" | "employee" | "collector" | "owner";

/**
 * An owner account has a single page, /today. Unknown or missing roles fall
 * back to the employee dashboard, as the login page always did.
 */
export function homePathForRole(role: string | null | undefined): string {
  switch (role) {
    case "manager":
      return "/manager/dashboard";
    case "collector":
      return "/collector/dashboard";
    case "owner":
      return "/today";
    default:
      return "/employee/dashboard";
  }
}

/**
 * Postgres refuses a role it does not know yet. That happens when an owner
 * account is saved before migration 013 has been run; say so plainly.
 */
export function describeRoleSaveError(message: string): string {
  return message.includes("invalid input value for enum user_role")
    ? "This role is not enabled in the database yet. Run migration 013_owner_role.sql, then try again."
    : message;
}
