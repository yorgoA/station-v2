"use client";

import { createBrowserClient } from "@supabase/ssr";
import { portalHere } from "../portal";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabasePublishableKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabasePublishableKey) {
  throw new Error(
    "Missing Supabase public env vars. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY."
  );
}

export function createSupabasePublicClient() {
  const url = supabaseUrl;
  const key = supabasePublishableKey;
  if (!url || !key) {
    throw new Error(
      "Missing Supabase public env vars. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY."
    );
  }
  // On a subdomain of the portal, the session cookie is shared with it (see lib/portal.ts).
  const portal = portalHere();
  return createBrowserClient(
    url,
    key,
    portal ? { cookieOptions: { domain: portal.cookieDomain } } : undefined
  );
}
