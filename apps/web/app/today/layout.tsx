import type { Metadata, Viewport } from "next";

// Same rule as the root layout: a local or preview tab is never mistaken for production.
const APP_ENV = process.env.NEXT_PUBLIC_APP_ENV ?? "local";
const TITLE = APP_ENV === "preview" ? "[preview] Today" : APP_ENV === "local" ? "[local] Today" : "Today";

/**
 * What a phone needs to keep this page on its home screen (Safari: Share ->
 * Add to Home Screen): a name, an icon, and permission to open full screen
 * without the browser bars. Set here, not in the root layout, so only this
 * page offers itself as an app and it always opens on /today.
 */
export const metadata: Metadata = {
  title: TITLE,
  manifest: "/today.webmanifest",
  appleWebApp: { capable: true, title: "Today", statusBarStyle: "default" },
  icons: { apple: "/icons/today-180.png" }
};

// viewportFit "cover" lets the page reach under the notch; globals.css pads it back in.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f6f3" },
    { media: "(prefers-color-scheme: dark)", color: "#0d0c10" }
  ]
};

export default function TodayLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return children;
}
