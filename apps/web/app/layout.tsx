import type { Metadata } from "next";
import { IBM_Plex_Sans } from "next/font/google";
import { headers } from "next/headers";
import { Presence } from "./_components/presence";
import "./globals.css";

// IBM Plex, the font of every Aoun Station app. Its digits all have the same width, so amounts
// line up in columns.
const plexSans = IBM_Plex_Sans({
  variable: "--font-plex-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"]
});

// Tab title is env-aware so a local tab is never confused with a prod tab.
// Prefix (not suffix) so it stays visible when the browser truncates the tab.
const APP_ENV = process.env.NEXT_PUBLIC_APP_ENV ?? "local"; // production | preview | local
const TITLE =
  APP_ENV === "preview" ? "[preview] Station V2" : APP_ENV === "local" ? "[local] Station V2" : "Station V2";

export const metadata: Metadata = {
  title: TITLE,
  description: "Electricity management V2 prototype"
};

// Applies a saved light/dark override before first paint, so switching the
// theme (app/_components/theme-toggle.tsx) doesn't flash the wrong palette
// on reload. Falls back to the OS setting (handled purely in CSS) otherwise.
const NO_FLASH_THEME_SCRIPT = `(function(){try{var t=localStorage.getItem('station_v2_theme');if(t==='light'||t==='dark'){document.documentElement.setAttribute('data-theme',t);}}catch(e){}})();`;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // This request's nonce (middleware.ts): the script below is written in the page itself, so it
  // must carry it. Reading it also makes every page render per request, which a nonce needs.
  const nonce = headers().get("x-nonce") ?? undefined;

  return (
    <html lang="en" data-app="electricity" className={plexSans.variable}>
      <head>
        {/* A browser hides a nonce once the page is read, so React is told not to compare it. */}
        <script
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: NO_FLASH_THEME_SCRIPT }}
        />
      </head>
      <body>
        {children}
        <Presence />
      </body>
    </html>
  );
}
