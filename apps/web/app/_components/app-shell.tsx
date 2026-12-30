"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { createSupabasePublicClient } from "../../lib/supabase/browser-public";
import { homePathForRole } from "../../lib/auth/role-home";
import { screenRole } from "../../lib/auth/screen-role";
import { portalConfirmUrl, portalHere, portalHomeUrl, portalLogoutUrl } from "../../lib/portal";
import { BuildBadge } from "./build-badge";
import { EmployeeView } from "./employee-view";
import { collectorNavItems, employeeNavItems, managerNavItems } from "./role-nav";
import { ThemeToggle } from "./theme-toggle";

export type NavItem = {
  href: string;
  label: string;
  icon:
    | "dashboard"
    | "customers"
    | "billing"
    | "preview"
    | "approvals"
    | "print"
    | "payments"
    | "review_qr"
    | "settings"
    | "phone"
    | "apps"
    | "logout";
};

type AppShellProps = {
  title: string;
  subtitle?: string;
  children: ReactNode;
  navItems?: NavItem[];
  appName?: string;
  /** Force a specific nav item active, overriding the default pathname-prefix match.
   *  Needed for shared detail routes (e.g. a monitor's detail page lives at the same
   *  URL as a customer's) where the pathname alone can't tell which nav item should light up. */
  activeHref?: string;
};

function NavIcon({ name }: { name: NavItem["icon"] }) {
  const common = {
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const
  };
  switch (name) {
    case "dashboard":
      return (
        <svg viewBox="0 0 24 24">
          <path {...common} d="M3 11.5L12 4l9 7.5" />
          <path {...common} d="M5 10.5V20h14v-9.5" />
        </svg>
      );
    case "customers":
      return (
        <svg viewBox="0 0 24 24">
          <circle {...common} cx="9" cy="8" r="3" />
          <path {...common} d="M3 19c0-3 2.5-5 6-5s6 2 6 5" />
          <circle {...common} cx="18" cy="9" r="2" />
          <path {...common} d="M15.5 18c.5-1.6 1.9-2.9 3.8-3.3" />
        </svg>
      );
    case "billing":
      return (
        <svg viewBox="0 0 24 24">
          <path {...common} d="M7 3h10v18l-3-2-2 2-2-2-3 2z" />
          <path {...common} d="M9 8h6M9 12h6" />
        </svg>
      );
    case "preview":
      return (
        <svg viewBox="0 0 24 24">
          <path {...common} d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z" />
          <circle {...common} cx="12" cy="12" r="3" />
        </svg>
      );
    case "approvals":
      return (
        <svg viewBox="0 0 24 24">
          <path {...common} d="M20 7L10 17l-6-6" />
        </svg>
      );
    case "print":
      return (
        <svg viewBox="0 0 24 24">
          <path {...common} d="M7 8V4h10v4" />
          <rect {...common} x="4" y="8" width="16" height="8" rx="2" />
          <path {...common} d="M7 14h10v6H7z" />
        </svg>
      );
    case "payments":
      return (
        <svg viewBox="0 0 24 24">
          <rect {...common} x="3" y="6" width="18" height="12" rx="2" />
          <path {...common} d="M3 10h18" />
          <path {...common} d="M7 15h3" />
        </svg>
      );
    case "review_qr":
      return (
        <svg viewBox="0 0 24 24">
          <path {...common} d="M4 4h5v5H4z" />
          <path {...common} d="M15 4h5v5h-5z" />
          <path {...common} d="M4 15h5v5H4z" />
          <path {...common} d="M15 15h2m-2 3h5m-2-3v5" />
        </svg>
      );
    case "settings":
      return (
        <svg viewBox="0 0 24 24">
          <circle {...common} cx="12" cy="12" r="3" />
          <path
            {...common}
            d="M19.4 15a1 1 0 0 0 .2 1.1l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1 1 0 0 0-1.1-.2 1 1 0 0 0-.6.9V20a2 2 0 1 1-4 0v-.1a1 1 0 0 0-.6-.9 1 1 0 0 0-1.1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1 1 0 0 0 .2-1.1 1 1 0 0 0-.9-.6H4a2 2 0 1 1 0-4h.1a1 1 0 0 0 .9-.6 1 1 0 0 0-.2-1.1l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1 1 0 0 0 1.1.2h.1a1 1 0 0 0 .5-.9V4a2 2 0 1 1 4 0v.1a1 1 0 0 0 .6.9 1 1 0 0 0 1.1-.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1 1 0 0 0-.2 1.1v.1a1 1 0 0 0 .9.5H20a2 2 0 1 1 0 4h-.1a1 1 0 0 0-.9.6z"
          />
        </svg>
      );
    case "phone":
      return (
        <svg viewBox="0 0 24 24">
          <rect {...common} x="7" y="3" width="10" height="18" rx="2" />
          <path {...common} d="M11 18h2" />
        </svg>
      );
    case "apps":
      return (
        <svg viewBox="0 0 24 24">
          <rect {...common} x="4" y="4" width="6" height="6" rx="1" />
          <rect {...common} x="14" y="4" width="6" height="6" rx="1" />
          <rect {...common} x="4" y="14" width="6" height="6" rx="1" />
          <rect {...common} x="14" y="14" width="6" height="6" rx="1" />
        </svg>
      );
    case "logout":
      return (
        <svg viewBox="0 0 24 24">
          <path {...common} d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
          <path {...common} d="M16 17l5-5-5-5" />
          <path {...common} d="M21 12H9" />
        </svg>
      );
  }
}

export function AppShell({ title, subtitle, children, navItems, appName, activeHref }: AppShellProps) {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [accessChecked, setAccessChecked] = useState(false);
  // "Employee view", for the one account that may use it; null for everyone else.
  const [view, setView] = useState<{ until: string | null } | null>(null);
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  const router = useRouter();
  const supabase = useMemo(() => createSupabasePublicClient(), []);

  /** Re-check auth when switching app areas — not on every /manager/* detail route change (avoids blanking the shell). */
  const accessZone = useMemo(() => {
    if (pathname.startsWith("/manager")) return "manager";
    if (pathname.startsWith("/employee")) return "employee";
    if (pathname.startsWith("/collector")) return "collector";
    return "general";
  }, [pathname]);
  const resolvedAppName = appName
    ? appName
    : pathname.startsWith("/manager")
      ? "Station V2 - Manager"
      : pathname.startsWith("/employee")
        ? "Station V2 - Employee"
        : pathname.startsWith("/collector")
          ? "Station V2 - Collector"
          : "Station V2";
  const resolvedNavItems =
    navItems ??
    (pathname.startsWith("/manager")
      ? managerNavItems
      : pathname.startsWith("/employee")
        ? employeeNavItems
        : pathname.startsWith("/collector")
          ? collectorNavItems
          : []);

  useEffect(() => {
    const saved = window.localStorage.getItem("station_v2_sidebar_open");
    if (saved === "0") setSidebarOpen(false);
  }, []);

  useEffect(() => {
    window.localStorage.setItem("station_v2_sidebar_open", sidebarOpen ? "1" : "0");
  }, [sidebarOpen]);

  useEffect(() => {
    let cancelled = false;
    setAccessChecked(false);

    async function checkAccess() {
      const path = pathnameRef.current;
      const { data } = await supabase.auth.getUser();
      const user = data.user;
      if (cancelled) return;
      if (!user) {
        router.push("/login");
        router.refresh();
        return;
      }

      // Not confirmed on their own device yet, and it is required here: to the portal, and back.
      // The server refuses everything meanwhile (requireRole), whatever this page does.
      const [{ data: deviceCheckMissing }, { role, mayView, viewUntil }] = await Promise.all([
        supabase.rpc("second_step_missing"),
        screenRole(supabase, user)
      ]);
      if (cancelled) return;
      const confirmUrl = deviceCheckMissing === true ? portalConfirmUrl() : null;
      if (confirmUrl) {
        window.location.replace(confirmUrl);
        return;
      }

      // An owner account has no area of its own under /manager, /employee or
      // /collector, so every check below sends it back to its single page.
      const homeByRole = homePathForRole(role);

      if (path.startsWith("/manager") && role !== "manager") {
        router.push(homeByRole);
        router.refresh();
        return;
      }
      if (path.startsWith("/employee") && role !== "employee") {
        router.push(homeByRole);
        router.refresh();
        return;
      }
      if (path.startsWith("/collector") && role !== "collector") {
        router.push(homeByRole);
        router.refresh();
        return;
      }
      setView(mayView ? { until: viewUntil } : null);
      setAccessChecked(true);
    }

    checkAccess();
    return () => {
      cancelled = true;
    };
  }, [accessZone, router, supabase]);

  async function handleLogout() {
    // With the portal, signing out happens there: it ends the session of every app at once.
    const portal = portalHere();
    if (portal) {
      window.location.assign(portalLogoutUrl(portal));
      return;
    }
    await supabase.auth.signOut();
    router.push("/login");
    router.refresh();
  }

  // Read in the browser only: nothing below is drawn before the access check, which runs there.
  const portal = accessChecked ? portalHere() : null;

  if (!accessChecked) {
    return (
      <main className="page" style={{ maxWidth: 420 }}>
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            Checking access...
          </p>
        </div>
      </main>
    );
  }

  // The brand of every Aoun Station app: the logo, the company, then this app. The area the
  // person is in ("Station V2 - Manager" gives "Manager") is the title above the menu lines.
  const area = resolvedAppName.replace(/^Station V2\s*-?\s*/, "");
  const brand = (
    <>
      <Image className="as-brand-mark" src="/logo.png" alt="" width={38} height={36} priority />
      <span className="as-brand-text">
        <b>Aoun Station</b>
        <small>Electricity</small>
      </span>
    </>
  );
  const homeHref = resolvedNavItems[0]?.href ?? "/";

  return (
    <div className={`app-shell ${sidebarOpen ? "" : "sidebar-collapsed"} ${view?.until ? "in-view" : ""}`}>
      {/* Phone only: the dark bar with the logo and the button that opens the menu. */}
      <header className="as-topbar">
        <Link className="as-brand" href={homeHref}>
          {brand}
        </Link>
        <button
          type="button"
          className="as-menu-button"
          onClick={() => setSidebarOpen(true)}
          aria-label="Open menu"
          title="Open menu"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            strokeLinecap="round"
            aria-hidden
          >
            <path d="M4 7h16M4 12h16M4 17h16" />
          </svg>
        </button>
      </header>
      <aside className={`sidebar as-side ${sidebarOpen ? "open" : "closed"}`}>
        <button
          type="button"
          className="sidebar-toggle sidebar-toggle-in-sidebar"
          onClick={() => setSidebarOpen((v) => !v)}
          aria-label={sidebarOpen ? "Close menu" : "Open menu"}
          title={sidebarOpen ? "Close menu" : "Open menu"}
        >
          {sidebarOpen ? "✕" : "☰"}
        </button>
        <Link className="as-brand" href={homeHref} title="Aoun Station · Electricity">
          {brand}
        </Link>
        <nav className="as-nav">
          {area ? <p className="as-nav-group">{area}</p> : null}
          {resolvedNavItems.map((item) => {
            const isActive = activeHref
              ? item.href === activeHref
              : pathname === item.href || (item.href !== "/" && pathname.startsWith(item.href));
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`nav-link as-nav-link ${isActive ? "active is-active" : ""}`}
                aria-current={isActive ? "page" : undefined}
                title={item.label}
              >
                <span className="nav-icon" aria-hidden>
                  <NavIcon name={item.icon} />
                </span>
                <span className="nav-label">{item.label}</span>
              </Link>
            );
          })}
        </nav>
        <div className="as-side-foot">
          {/* Back to the portal and its list of apps, for everyone. Only when opened through the portal. */}
          {portal ? (
            <a className="portal-link as-nav-link" href={portalHomeUrl(portal)} title="All apps">
              <span className="nav-icon" aria-hidden>
                <NavIcon name="apps" />
              </span>
              <span className="nav-label">All apps</span>
            </a>
          ) : null}
          <ThemeToggle menu />
          <button type="button" className="logout-btn as-nav-link" onClick={handleLogout} title="Logout">
            <span className="nav-icon" aria-hidden>
              <NavIcon name="logout" />
            </span>
            <span className="nav-label">Logout</span>
          </button>
        </div>
      </aside>
      {!sidebarOpen ? null : (
        <button
          type="button"
          className="sidebar-backdrop"
          aria-label="Close menu backdrop"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <section className="content">
        <header className="page-header">
          <h1>{title}</h1>
          {subtitle ? <p className="muted">{subtitle}</p> : null}
        </header>
        <main>{children}</main>
        <BuildBadge />
      </section>
      {view ? <EmployeeView until={view.until} /> : null}
    </div>
  );
}
