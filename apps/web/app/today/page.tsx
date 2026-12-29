"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { homePathForRole } from "../../lib/auth/role-home";
import { portalConfirmUrl, portalHere, portalHomeUrl, portalLogoutUrl } from "../../lib/portal";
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
  /** "all", or the code of the station the page is limited to. */
  const [station, setStation] = useState("all");
  const stationRef = useRef("all");
  /** The station whose figures are on screen. */
  const shownStationRef = useRef("all");
  const loadingRef = useRef(false);
  /** Counts the requests sent, so an answer that a newer request has replaced is dropped. */
  const requestRef = useRef(0);

  /** @param replace  start even while another request is running (the station was changed) */
  const load = useCallback(
    async (replace = false) => {
      if (loadingRef.current && !replace) return;
      const request = ++requestRef.current;
      const isCurrent = () => request === requestRef.current;
      loadingRef.current = true;
      setRefreshing(true);
      try {
        const wanted = stationRef.current;
        const response = await fetch(
          wanted === "all" ? "/api/today" : `/api/today?region=${encodeURIComponent(wanted)}`,
          { cache: "no-store" }
        );
        if (!isCurrent()) return;
        if (response.status === 401) {
          router.replace("/login");
          return;
        }
        if (response.status === 403) {
          const body = (await response.json().catch(() => ({}))) as { error?: string; deviceCheck?: boolean };
          // Not confirmed on their own device yet, and it is required here: to the portal, and back.
          const confirmUrl = body.deviceCheck ? portalConfirmUrl() : null;
          if (confirmUrl) {
            window.location.replace(confirmUrl);
            return;
          }
          const { data: session } = await supabase.auth.getUser();
          const role =
            (session.user?.user_metadata?.role as string | undefined) ??
            (session.user?.app_metadata?.role as string | undefined);
          if (role !== "owner" && role !== "manager") {
            router.replace(homePathForRole(role));
            return;
          }
          if (isCurrent()) setRefusal(body.error ?? "This account cannot open this page.");
          return;
        }
        if (!response.ok) throw new Error(`Unexpected status ${response.status}`);
        const summary = (await response.json()) as TodayResponse;
        if (!isCurrent()) return;
        setData(summary);
        // The server answers "all" for a station it does not know (any more).
        shownStationRef.current = summary.region;
        stationRef.current = summary.region;
        setStation(summary.region);
        setRefreshError(null);
        setRefusal(null);
      } catch {
        if (!isCurrent()) return;
        // The figures on screen are still the previous station's: go back to it.
        stationRef.current = shownStationRef.current;
        setStation(shownStationRef.current);
        setRefreshError("Could not refresh.");
      } finally {
        if (isCurrent()) {
          loadingRef.current = false;
          setRefreshing(false);
        }
      }
    },
    [router, supabase]
  );

  const chooseStation = useCallback(
    (code: string) => {
      if (code === stationRef.current) return;
      stationRef.current = code;
      setStation(code);
      load(true);
    },
    [load]
  );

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
              <button type="button" onClick={() => load()} disabled={refreshing}>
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
      station={station}
      onStation={chooseStation}
      refreshing={refreshing}
      refreshError={refreshError}
      onRefresh={() => load()}
      onSignOut={signOut}
      allAppsHref={allAppsHref}
    />
  );
}
