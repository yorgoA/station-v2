/** @type {import('next').NextConfig} */
const { execSync } = require("child_process");

function shortSha() {
  if (process.env.VERCEL_GIT_COMMIT_SHA) return process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 7);
  try {
    return execSync("git rev-parse --short HEAD").toString().trim();
  } catch {
    return "dev";
  }
}

/**
 * The ten report pages became three lists opened from the manager home. A
 * saved address of an old report opens the list that replaced it; "?month="
 * and "&region=" in the address are carried over as they are.
 */
const oldReports = [
  ["/manager/reports", "/manager/dashboard"],
  ["/manager/reports/overview", "/manager/dashboard"],
  ["/manager/reports/money_overview", "/manager/dashboard"],
  ["/manager/reports/kwh_overview", "/manager/dashboard"],
  ["/manager/reports/bills", "/manager/bills"],
  ["/manager/reports/payments", "/manager/payments"],
  ["/manager/reports/free_customers", "/manager/loss"],
  ["/manager/reports/monitors", "/manager/loss"],
  ["/manager/reports/loss-analysis", "/manager/loss"],
  ["/manager/reports/loss_mrah", "/manager/loss?region=mrah"],
  ["/manager/reports/loss_printania", "/manager/loss?region=printania"],
  ["/manager/reports/audit", "/manager/approvals/history"]
];

/**
 * Sent with every answer. The Content-Security-Policy is not here: it changes
 * with every request (a nonce) and is set in middleware.ts.
 */
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  // The whole app is private: keep it out of search engines.
  { key: "X-Robots-Tag", value: "noindex, nofollow" }
];

/**
 * The app's old address, from before the company domain. The shared sign-in
 * only works on the company domain, so anyone arriving on the old address is
 * sent to the same page there. Only this exact name: the addresses Vercel makes
 * for a pull request, and localhost, are left alone. /api/cron/* is left out
 * too: Vercel's scheduler calls the old address and does not follow a redirect.
 */
const oldAddress = {
  source: "/:path((?!api/cron/).*)",
  has: [{ type: "host", value: "station-v2\\.vercel\\.app" }],
  destination: "https://electricity.station-aoun.com/:path",
  permanent: false
};

const nextConfig = {
  reactStrictMode: true,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  async redirects() {
    return [
      oldAddress,
      ...oldReports.map(([source, destination]) => ({ source, destination, permanent: false }))
    ];
  },
  env: {
    // Inlined at build time; shown in the footer build badge so we can tell
    // which commit / environment a running page came from.
    NEXT_PUBLIC_APP_VERSION: require("./package.json").version,
    NEXT_PUBLIC_APP_COMMIT: shortSha(),
    NEXT_PUBLIC_APP_ENV: process.env.VERCEL_ENV || "local",
    NEXT_PUBLIC_APP_BRANCH: process.env.VERCEL_GIT_COMMIT_REF || "",
    NEXT_PUBLIC_APP_BUILT_AT: new Date().toISOString()
  }
};

module.exports = nextConfig;
