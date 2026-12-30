// One login for all the apps: the portal (NEXT_PUBLIC_PORTAL_URL, e.g. https://example.com) signs
// people in and leaves the session cookie on its own domain, so every app on a subdomain of it
// (electricity.example.com) reads the same session.
//
// It only applies when this app is opened on a subdomain of the portal. On any other address
// (the vercel.app one, localhost) the app keeps its own login page, exactly as before: a browser
// refuses a cookie for a domain the page is not on.

const PORTAL_URL = (process.env.NEXT_PUBLIC_PORTAL_URL ?? "").replace(/\/+$/, "");

export type Portal = {
  /** The portal's address, without a trailing slash. */
  url: string;
  /** The domain the session cookie is shared on. */
  cookieDomain: string;
};

/** The portal, when this app is opened on one of its subdomains; otherwise null. */
export function portalFor(host: string | null | undefined): Portal | null {
  if (!PORTAL_URL || !host) return null;
  let domain: string;
  try {
    domain = new URL(PORTAL_URL).hostname;
  } catch {
    return null;
  }
  const name = host.split(":")[0].toLowerCase();
  return name.endsWith(`.${domain}`) ? { url: PORTAL_URL, cookieDomain: domain } : null;
}

/** The portal, for the page open in this browser tab. */
export function portalHere(): Portal | null {
  return typeof window === "undefined" ? null : portalFor(window.location.hostname);
}

/** The portal's sign-in page, coming back to `returnTo` (a full address of this app) afterwards. */
export function portalLoginUrl(portal: Portal, returnTo: string) {
  return `${portal.url}/?next=${encodeURIComponent(returnTo)}`;
}

/**
 * Where a signed-in person goes when their session has not passed the device check: the portal's
 * "Confirm it's you" page, which sends them back to this page afterwards. Opened outside the
 * company domain, the session is not the portal's: the person starts again at the portal. Null
 * when this app has no portal at all.
 */
export function portalConfirmUrl(): string | null {
  const portal = portalHere();
  if (portal) return `${portal.url}/confirm?next=${encodeURIComponent(window.location.href)}`;
  return PORTAL_URL ? `${PORTAL_URL}/` : null;
}

/** The portal page that ends "Employee view" in every app, then opens `returnTo` (a full address of this app) again. */
export function portalEmployeeViewEndUrl(portal: Portal, returnTo: string) {
  return `${portal.url}/employee-view?end=1&next=${encodeURIComponent(returnTo)}`;
}

/** The portal's home page: the list of the person's apps. */
export function portalHomeUrl(portal: Portal) {
  return `${portal.url}/`;
}

/** The portal page that signs the person out of every app. */
export function portalLogoutUrl(portal: Portal) {
  return `${portal.url}/logout`;
}

/** Where accounts are managed (add, role, password, remove), for every app; null without a portal. */
export const PORTAL_USERS_URL = PORTAL_URL ? `${PORTAL_URL}/users` : null;
