"use client";

import { useEffect } from "react";
import { createSupabasePublicClient } from "../../lib/supabase/browser-public";

// Tells the portal's "Online" page that this person has the app open: once when a page opens,
// then every minute while the screen is on, and again when they come back to the app.
// See db/migrations/017_portal_presence.sql. It shows nothing and is never in the
// way: when nobody is signed in, or the signal fails, nothing happens.
export function Presence() {
  useEffect(() => {
    const supabase = createSupabasePublicClient();
    const ping = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const { data } = await supabase.auth.getSession();
        if (data.session) await supabase.rpc("portal_presence_ping");
      } catch {
        // ignored
      }
    };
    void ping();
    const timer = setInterval(ping, 60_000);
    document.addEventListener("visibilitychange", ping);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", ping);
    };
  }, []);

  return null;
}
