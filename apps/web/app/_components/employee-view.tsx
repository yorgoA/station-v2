"use client";

import { useEffect } from "react";
import { createSupabasePublicClient } from "../../lib/supabase/browser-public";
import { portalEmployeeViewEndUrl, portalHere } from "../../lib/portal";

/**
 * For the portal's owner only. In "Employee view" (db/migrations/023_employee_view.sql): the yellow
 * line at the bottom of every page, which says so and is the way back. The switch itself is on the
 * portal, which turns the view on and off in every app at once.
 *
 * The page is opened again when the view ends by itself, and when the owner comes back to this tab
 * after switching in another one: what they may open is no longer the same.
 */
export function EmployeeView({ until }: { until: string | null }) {
  useEffect(() => {
    const supabase = createSupabasePublicClient();
    const look = async () => {
      if (document.visibilityState !== "visible") return;
      const { data, error } = await supabase.rpc("portal_employee_view");
      if (error) return;
      const now = (data as { until?: string | null } | null)?.until ?? null;
      if (now !== until) window.location.reload();
    };
    document.addEventListener("visibilitychange", look);
    const timer = until ? setTimeout(look, Math.max(0, Date.parse(until) - Date.now()) + 1000) : undefined;
    return () => {
      document.removeEventListener("visibilitychange", look);
      clearTimeout(timer);
    };
  }, [until]);

  if (!until) return null;
  const portal = portalHere();
  const ends = new Date(until).toLocaleTimeString("en-GB", {
    timeZone: "Asia/Beirut",
    hour: "2-digit",
    minute: "2-digit"
  });
  return (
    <div className="view-bar" role="status">
      <span>
        <b>Employee view</b> until {ends}. What you save is real.
      </span>
      {portal ? (
        <button
          type="button"
          onClick={() => window.location.assign(portalEmployeeViewEndUrl(portal, window.location.href))}
        >
          Switch back
        </button>
      ) : null}
    </div>
  );
}
