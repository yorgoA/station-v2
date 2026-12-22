"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  Cell,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import { AppShell } from "../../../_components/app-shell";
import { managerNavItems } from "../../../_components/role-nav";
import { ReportScopeFilters, ReportScopeLabel, useReportScope } from "../_components/report-scope-controls";
import { CURRENT_MONTH_KEY, MONTH_OPTIONS } from "../../../../lib/constants/months";
import { formatLbp, formatNumber } from "../../../../lib/format";
import {
  clearLegacyGeneratorKwh,
  fetchGeneratorReadings,
  readLegacyGeneratorKwh,
  saveGeneratorKwh
} from "../../../../lib/reports/generator-readings";

const MONEY_RATE_PER_KWH = 400;
// Last 6 real months up to the current one, oldest first -- no future months (no bills exist yet).
const TREND_MONTHS = MONTH_OPTIONS.filter((m) => m <= CURRENT_MONTH_KEY)
  .slice(0, 6)
  .reverse();

async function fetchAppCalculatedKwh(monthKey: string, region: "mrah" | "printania"): Promise<number> {
  const response = await fetch(`/api/reports/manager?month=${monthKey}&region=${region}`);
  if (!response.ok) return 0;
  const payload = (await response.json()) as { kwhOverview?: { totalKwhProduced?: number } };
  return Number(payload.kwhOverview?.totalKwhProduced ?? 0);
}

function LossMrahReportContent() {
  const searchParams = useSearchParams();
  const { monthKey, setMonthKey, region, setRegion } = useReportScope({ searchParams });
  const [generatedKwh, setGeneratedKwh] = useState("");
  const [validated, setValidated] = useState(false);
  /** Generator kWh saved in the database for this region: month key -> kWh. */
  const [readings, setReadings] = useState<Record<string, number>>({});
  const [readingsLoaded, setReadingsLoaded] = useState(false);
  /** True while the box shows a value this browser kept from before it was saved in the database. */
  const [keptOnThisDevice, setKeptOnThisDevice] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [appCalculatedKwh, setAppCalculatedKwh] = useState(0);
  const [trendAppKwh, setTrendAppKwh] = useState<Record<string, number>>({});
  const regionCode = region === "printania" ? "printania" : "mrah";

  useEffect(() => {
    let cancelled = false;
    fetchAppCalculatedKwh(monthKey, region === "printania" ? "printania" : "mrah").then((value) => {
      if (!cancelled) setAppCalculatedKwh(value);
    });
    return () => {
      cancelled = true;
    };
  }, [monthKey, region]);

  useEffect(() => {
    let cancelled = false;
    Promise.all(
      TREND_MONTHS.map(
        async (month) =>
          [month, await fetchAppCalculatedKwh(month, region === "printania" ? "printania" : "mrah")] as const
      )
    ).then((entries) => {
      if (cancelled) return;
      setTrendAppKwh(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
    };
  }, [region]);

  useEffect(() => {
    let cancelled = false;
    setReadingsLoaded(false);
    fetchGeneratorReadings(regionCode)
      .then((saved) => {
        if (cancelled) return;
        setReadings(saved);
        setReadingsLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setReadings({});
        setReadingsLoaded(true);
        setSaveError("The saved generator kWh could not be loaded.");
      });
    return () => {
      cancelled = true;
    };
  }, [regionCode]);

  // The box shows what is saved for the month. A value this browser kept from
  // before is offered back, unsaved, until the manager validates it.
  useEffect(() => {
    if (!readingsLoaded) return;
    const saved = readings[monthKey];
    if (saved !== undefined) {
      clearLegacyGeneratorKwh(regionCode, monthKey);
      setGeneratedKwh(String(saved));
      setValidated(true);
      setKeptOnThisDevice(false);
      return;
    }
    const kept = readLegacyGeneratorKwh(regionCode, monthKey);
    setGeneratedKwh(kept === null ? "" : String(kept));
    setKeptOnThisDevice(kept !== null);
    setValidated(false);
  }, [readingsLoaded, readings, monthKey, regionCode]);

  /** Validate = save in the database, for every device. */
  async function validate() {
    const kwh = Number(generatedKwh);
    if (!Number.isFinite(kwh) || kwh <= 0) {
      setSaveError("Type the kWh the generator produced, above 0.");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await saveGeneratorKwh(monthKey, regionCode, kwh);
      clearLegacyGeneratorKwh(regionCode, monthKey);
      setReadings((current) => ({ ...current, [monthKey]: kwh }));
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : "The generator kWh could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  const { diff, lossPercent } = useMemo(() => {
    const generated = Number(generatedKwh || "0");
    const difference = generated - appCalculatedKwh;
    const percent = generated > 0 ? ((difference / generated) * 100).toFixed(2) : "0.00";
    return { diff: difference, lossPercent: percent };
  }, [generatedKwh, appCalculatedKwh]);

  const comparisonChartData = useMemo(
    () => [
      { metric: "Generated (manual)", kwh: Number(generatedKwh || "0"), color: "#0f766e" },
      { metric: "App calculated", kwh: appCalculatedKwh, color: "#2563eb" }
    ],
    [generatedKwh, appCalculatedKwh]
  );

  const monthlyLossTrendData = useMemo(() => {
    return TREND_MONTHS.map((month) => {
      const generated = readings[month] ?? 0;
      const appKwh = trendAppKwh[month] ?? 0;
      const monthDiff = generated - appKwh;
      const monthLossPercent = generated > 0 ? Number(((monthDiff / generated) * 100).toFixed(2)) : 0;
      return { month, generated, appKwh, diffKwh: monthDiff, lossPercent: monthLossPercent };
    });
  }, [readings, trendAppKwh]);

  const hasInput = generatedKwh.trim() !== "";
  const reportedAmount = appCalculatedKwh * MONEY_RATE_PER_KWH;
  const actualAmount = Number(generatedKwh || "0") * MONEY_RATE_PER_KWH;
  const moneyGap = actualAmount - reportedAmount;

  const moneyComparisonData = useMemo(
    () => [
      { metric: "Actual (manual)", amount: actualAmount, color: "#0f766e" },
      { metric: "Reported (app)", amount: reportedAmount, color: "#2563eb" },
      { metric: "Money gap", amount: moneyGap, color: "#b91c1c" }
    ],
    [actualAmount, reportedAmount, moneyGap]
  );

  return (
    <AppShell
      title="Actual vs Reported"
      subtitle="Manual monthly generated kWh input with kWh and money comparison graphs"
      navItems={managerNavItems}
    >
      <Link href="/manager/reports" className="back-link">
        ← Back to Reports
      </Link>
      <div className="card">
        <ReportScopeFilters
          idPrefix="loss-mrah"
          monthKey={monthKey}
          onMonthChange={setMonthKey}
          region={region}
          onRegionChange={setRegion}
        />
        <div style={{ marginTop: 8 }}>
          <ReportScopeLabel monthKey={monthKey} region={region} />
        </div>
      </div>
      <div className="card">
        <label htmlFor="mrah-generated-kwh">
          Generated kWh (manual):{" "}
          <input
            id="mrah-generated-kwh"
            type="number"
            value={generatedKwh}
            onChange={(e) => setGeneratedKwh(e.target.value)}
            disabled={validated || saving}
          />
        </label>
        {saveError ? (
          <p style={{ color: "var(--danger)" }} role="alert">
            {saveError}
          </p>
        ) : readings[monthKey] !== undefined && validated ? (
          <p style={{ color: "var(--success)" }}>Monthly generator input saved, for every device.</p>
        ) : keptOnThisDevice ? (
          <p style={{ color: "var(--warning)" }}>
            Typed earlier on this device and not saved yet. Check it, then press Validate.
          </p>
        ) : hasInput ? (
          <p style={{ color: "var(--warning)" }}>Not saved yet: press Validate to save it.</p>
        ) : (
          <p style={{ color: "var(--warning)" }}>Reminder: monthly generator input is missing.</p>
        )}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className="success-btn"
            onClick={validate}
            disabled={!hasInput || validated || saving}
            title={!hasInput ? "Enter generated kWh first" : "Save and lock this value"}
          >
            {saving ? "Saving..." : validated ? "Validated" : "Validate"}
          </button>
          <button
            type="button"
            className={validated ? "warning-btn" : ""}
            onClick={() => setValidated(false)}
            disabled={!hasInput || saving}
          >
            Modify
          </button>
        </div>
        {validated && (
          <p className="muted" style={{ marginBottom: 0 }}>
            Validated input is locked (grey). Use Modify to unlock and edit.
          </p>
        )}
      </div>

      <div className="card">
        <h3>Current Month Snapshot</h3>
        <table>
          <thead>
            <tr>
              <th>Metric</th>
              <th>Value</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Generated (manual)</td>
              <td>{formatNumber(Number(generatedKwh || "0"))} kWh</td>
            </tr>
            <tr>
              <td>App calculated</td>
              <td>{formatNumber(appCalculatedKwh, { maxDecimals: 1 })} kWh</td>
            </tr>
            <tr>
              <td>kWh Difference</td>
              <td>{formatNumber(diff, { maxDecimals: 1 })} kWh</td>
            </tr>
            <tr>
              <td>Loss %</td>
              <td>{lossPercent}%</td>
            </tr>
            <tr>
              <td>Actual amount (manual)</td>
              <td>{formatLbp(actualAmount)}</td>
            </tr>
            <tr>
              <td>Reported amount (app)</td>
              <td>{formatLbp(reportedAmount)}</td>
            </tr>
            <tr>
              <td>Money gap</td>
              <td>{formatLbp(moneyGap)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="card">
        <h3>Graph 1: Generated kWh vs App Total kWh</h3>
        <div style={{ width: "100%", height: 320 }}>
          <ResponsiveContainer>
            <BarChart data={comparisonChartData} margin={{ top: 12, right: 24, left: 8, bottom: 8 }}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="metric" />
              <YAxis />
              <Tooltip formatter={(value) => `${formatNumber(Number(value), { maxDecimals: 1 })} kWh`} />
              <Legend />
              <Bar dataKey="kwh" name="kWh" radius={[8, 8, 0, 0]}>
                {comparisonChartData.map((entry) => (
                  <Cell key={entry.metric} fill={entry.color} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="card">
        <h3>Graph 2: Monthly Loss Analysis (Old Months)</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          Shows loss trend by month. Add/validate generated kWh for each month to build this history.
        </p>
        <div style={{ width: "100%", height: 340 }}>
          <ResponsiveContainer>
            <LineChart data={monthlyLossTrendData} margin={{ top: 12, right: 24, left: 8, bottom: 8 }}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="month" />
              <YAxis yAxisId="left" />
              <YAxis yAxisId="right" orientation="right" unit="%" />
              <Tooltip
                formatter={(value, name) =>
                  name === "Loss %"
                    ? `${Number(value).toFixed(2)}%`
                    : `${formatNumber(Number(value), { maxDecimals: 1 })} kWh`
                }
              />
              <Legend />
              <Bar
                yAxisId="left"
                dataKey="diffKwh"
                name="kWh Difference"
                fill="#dc2626"
                radius={[8, 8, 0, 0]}
              />
              <Line
                yAxisId="right"
                type="monotone"
                dataKey="lossPercent"
                name="Loss %"
                stroke="#f59e0b"
                strokeWidth={3}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>
      <div className="card">
        <h3>Graph 3: Money Difference / Loss</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          Compares actual (manual) vs reported (app) amounts and highlights the money gap.
        </p>
        <div style={{ width: "100%", height: 320 }}>
          <ResponsiveContainer>
            <BarChart data={moneyComparisonData} margin={{ top: 12, right: 24, left: 8, bottom: 8 }}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="metric" />
              <YAxis />
              <Tooltip formatter={(value) => formatLbp(Number(value))} />
              <Legend />
              <Bar dataKey="amount" name="Amount (LBP)" radius={[8, 8, 0, 0]}>
                {moneyComparisonData.map((entry) => (
                  <Cell key={entry.metric} fill={entry.color} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </AppShell>
  );
}

export default function LossMrahPage() {
  return (
    <Suspense fallback={<div className="card">Loading report...</div>}>
      <LossMrahReportContent />
    </Suspense>
  );
}
