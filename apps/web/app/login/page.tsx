"use client";

import Image from "next/image";
import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createSupabasePublicClient } from "../../lib/supabase/browser-public";
import { homePathForRole } from "../../lib/auth/role-home";
import { portalHere, portalLoginUrl } from "../../lib/portal";
import { BuildBadge } from "../_components/build-badge";
import { ThemeToggle } from "../_components/theme-toggle";

export default function LoginPage() {
  const router = useRouter();
  const supabase = createSupabasePublicClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // With the portal, signing in happens there, and this page only passes people on: to their
  // home page when the portal's session is already here, to the portal otherwise.
  // /login?here=1 keeps this form.
  const [handingOver, setHandingOver] = useState(true);

  useEffect(() => {
    const portal = portalHere();
    if (!portal || new URLSearchParams(window.location.search).has("here")) {
      setHandingOver(false);
      return;
    }
    let cancelled = false;
    void supabase.auth.getUser().then(({ data }) => {
      if (cancelled) return;
      if (!data.user) {
        window.location.assign(portalLoginUrl(portal, `${window.location.origin}/`));
        return;
      }
      const role =
        (data.user.user_metadata?.role as string | undefined) ??
        (data.user.app_metadata?.role as string | undefined) ??
        "employee";
      router.replace(homePathForRole(role));
    });
    return () => {
      cancelled = true;
    };
  }, [router, supabase]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);

    const { data, error: signInError } = await supabase.auth.signInWithPassword({
      email,
      password
    });

    if (signInError || !data.user) {
      setError(signInError?.message ?? "Unable to sign in.");
      setLoading(false);
      return;
    }

    const role =
      (data.user.user_metadata?.role as string | undefined) ??
      (data.user.app_metadata?.role as string | undefined) ??
      "employee";

    router.push(homePathForRole(role));
    router.refresh();
  }

  if (handingOver) return null;

  return (
    <main
      className="page"
      style={{
        maxWidth: 420,
        minHeight: "100dvh",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center"
      }}
    >
      <ThemeToggle fixed />
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16 }}>
        <Image src="/logo.png" alt="" width={46} height={44} priority />
        <div style={{ lineHeight: 1.25 }}>
          <div style={{ fontWeight: 600, fontSize: "1.05rem" }}>Aoun Station</div>
          <div style={{ color: "var(--as-accent-text)", fontSize: "0.85rem", fontWeight: 500 }}>
            Electricity
          </div>
        </div>
      </div>
      <div className="card" style={{ borderTop: "3px solid var(--accent)" }}>
        <h1>Station V2 Login</h1>
        <p className="muted">Sign in with your Supabase account.</p>
        <form onSubmit={onSubmit}>
          <label htmlFor="email">Email</label>
          <input
            id="email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            style={{ width: "100%", margin: "6px 0 12px" }}
          />

          <label htmlFor="password">Password</label>
          <input
            id="password"
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            style={{ width: "100%", margin: "6px 0 14px" }}
          />

          <button type="submit" disabled={loading} style={{ width: "100%" }}>
            {loading ? "Signing in..." : "Sign in"}
          </button>
        </form>
        {error && <p style={{ color: "var(--danger)", marginTop: 12 }}>{error}</p>}
      </div>
      <BuildBadge />
    </main>
  );
}
