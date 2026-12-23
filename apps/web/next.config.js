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

const nextConfig = {
  reactStrictMode: true,
  async redirects() {
    return oldReports.map(([source, destination]) => ({ source, destination, permanent: false }));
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
