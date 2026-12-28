/**
 * Content-Security-Policy, built per request so scripts can carry a one-time
 * nonce (see middleware.ts). The same approach as the other Aoun Station apps.
 *
 * Scripts: only our own files and the ones Next.js itself loads (nonce +
 *          strict-dynamic); no inline or eval scripts in production.
 * Styles:  'unsafe-inline' is kept for styles only (the pages use inline style
 *          attributes, and the bill print page writes its own <style>); a style
 *          cannot run code.
 * Images:  our own files, pictures held in the page ("data:", the QR codes and
 *          the older meter photos) and photos being shrunk before upload ("blob:").
 * Network: the browser talks only to this site and to our Supabase project
 *          (sign-in and the "I am here" signal).
 */
export function buildCsp(nonce: string): string {
  const isDev = process.env.NODE_ENV === "development";

  let supabase = "";
  try {
    supabase = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").origin;
  } catch {
    // Not set: the app does not start without it anyway (lib/supabase/browser-public.ts).
  }

  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    ["connect-src 'self'", supabase, isDev ? "ws: wss:" : ""].filter(Boolean).join(" "),
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ];
  // Only where the site is served over https (Vercel), not for a build run on this computer.
  if (!isDev && process.env.NEXT_PUBLIC_APP_ENV !== "local") directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}
