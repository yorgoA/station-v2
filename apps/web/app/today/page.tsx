"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { homePathForRole } from "../../lib/auth/role-home";
import { portalHere, portalHomeUrl, portalLogoutUrl } from "../../lib/portal";
import { createSupabasePublicClient } from "../../lib/supabase/browser-public";
import type { TodayResponse } from "../../lib/types/today";
import { TodayView } from "./today-view";

/** How often the figures refresh by themselves while the page is on screen. */
const REFRESH_EVERY_MS = 60_000;

/**
 * The owner's single page: today's cash, the month's bills, energy and what
 * needs attention. Read-only and without a menu on purpose -- there is nowhere
 * to go from here and nothing to change. /api/today decides who may see the
 * figures; this component only sends other people back where they belong.
 */
export default function TodayPage() {
  const router = useRouter();
  const supabase = useMemo(() => createSupabasePublicClient(), []);
  const [data, setData] = useState<TodayResponse | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  /** A refusal from the server that sending the person elsewhere would not fix. */
  const [refusal, setRefusal] = useState<string | null>(null);
  const loadingRef = useRef(false);

  const load = useCallback(async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setRefreshing(true);
    try {
      const response = await fetch("/api/today", { cache: "no-store" });
      if (response.status === 401) {
        router.replace("/login");
        return;
      }
      if (response.status === 403) {
        const { data: session } = await supabase.auth.getUser();
        const role =
          (session.user?.user_metadata?.role as string | undefined) ??
          (session.user?.app_metadata?.role as string | undefined);
        if (role !== "owner" && role !== "manager") {
          router.replace(homePathForRole(role));
          return;
        }
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        setRefusal(body.error ?? "This account cannot open this page.");
        return;
      }
      if (!response.ok) throw new Error(`Unexpected status ${response.status}`);
      setData((await response.json()) as TodayResponse);
      setRefreshError(null);
      setRefusal(null);
    } catch {
      setRefreshError("Could not refresh.");
    } finally {
      loadingRef.current = false;
      setRefreshing(false);
    }
  }, [router, supabase]);

  useEffect(() => {
    load();
    const refreshIfVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    const timer = window.setInterval(refreshIfVisible, REFRESH_EVERY_MS);
    // Reopening the page from the phone's home screen brings it back to the
    // front without reloading it, so refresh then instead of showing old figures.
    document.addEventListener("visibilitychange", refreshIfVisible);
    window.addEventListener("online", refreshIfVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshIfVisible);
      window.removeEventListener("online", refreshIfVisible);
    };
  }, [load]);

  const signOut = useCallback(async () => {
    // With the portal, signing out happens there: it ends the session of every app at once.
    const portal = portalHere();
    if (portal) {
      window.location.assign(portalLogoutUrl(portal));
      return;
    }
    await supabase.auth.signOut();
    router.replace("/login");
    router.refresh();
  }, [router, supabase]);

  if (refusal) {
    return (
      <main className="today-page">
        <div className="today-card">
          <p role="alert">{refusal}</p>
          <button type="button" onClick={signOut}>
            Sign out
          </button>
        </div>
      </main>
    );
  }

  if (!data) {
    return (
      <main className="today-page">
        <div className="today-card">
          {refreshError ? (
            <>
              <p role="alert">Could not load today&apos;s figures. Check the connection and try again.</p>
              <button type="button" onClick={load} disabled={refreshing}>
                Try again
              </button>
            </>
          ) : (
            <p className="today-sub" role="status">
              Loading today&apos;s figures...
            </p>
          )}
        </div>
      </main>
    );
  }

  // The figures are loaded in the browser, so this is only ever read there.
  const portal = portalHere();
  const allAppsHref = portal ? portalHomeUrl(portal) : null;

  return (
    <TodayView
      data={data}
      refreshing={refreshing}
      refreshError={refreshError}
      onRefresh={load}
      onSignOut={signOut}
      allAppsHref={allAppsHref}
    />
  );
}
